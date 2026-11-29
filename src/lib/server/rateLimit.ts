import "server-only";
import { dbConfigured, sql } from "./db";
import { ensureSchema } from "./schema";

// Shared rate limit: hits are stored in the database so every serverless
// instance sees the same counts. Falls back to a per-instance memory counter
// only when no database is configured (local development).
const hits = new Map<string, number[]>();

function memoryLimited(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) hits.clear();
  return list.length > max;
}

export async function rateLimited(key: string, max: number, windowMs: number): Promise<boolean> {
  if (!dbConfigured()) return memoryLimited(key, max, windowMs);
  try {
    await ensureSchema();
    const secs = Math.ceil(windowMs / 1000);
    await sql`insert into rate_hits (key, at) values (${key}, now())`;
    // Keep the table small: about 2% of calls also clear hits older than a day.
    if (Math.random() < 0.02) await sql`delete from rate_hits where at < now() - interval '1 day'`;
    const rows = await sql<{ n: number }>`select count(*) :: int as n from rate_hits
      where key = ${key} and at > now() - make_interval(secs => ${secs} :: double precision)`;
    return (rows[0]?.n ?? 0) > max;
  } catch (e) {
    // If the database is unreachable, keep a best-effort limit rather than none.
    console.error("[rateLimit] db failed, using memory", e instanceof Error ? e.message : e);
    return memoryLimited(key, max, windowMs);
  }
}

/**
 * The client's IP. Vercel sets x-vercel-forwarded-for itself; the first entry of
 * x-forwarded-for can be typed by the client, so it is only a fallback.
 */
export const clientIp = (req: Request) =>
  req.headers.get("x-vercel-forwarded-for")?.split(",")[0].trim() ||
  req.headers.get("x-real-ip") ||
  (req.headers.get("x-forwarded-for") ?? "").split(",").pop()?.trim() ||
  "unknown";
