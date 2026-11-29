import "server-only";

/**
 * Blocks cross-site form posts and fetches to payment routes. A browser always
 * sends Origin on a POST; if it is present and is not this site, refuse it.
 * Requests with no Origin (server-to-server, tools) are not browser requests.
 */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(req.url).host;
  } catch {
    return false;
  }
}
