import { NextResponse } from "next/server";
import { z } from "zod";
import { getProduct } from "@/lib/server/catalog";
import { priceCart } from "@/lib/server/cartPricing";
import { uiFor } from "@/lib/i18n/ui";
import { checkCoupon } from "@/lib/server/coupons";
import { clientIp, rateLimited } from "@/lib/server/rateLimit";
import { sameOrigin } from "@/lib/server/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  code: z.string().max(40),
  bracelet: z.string().max(60),
  mobile: z.string().regex(/^[6-9]\d{9}$/).optional().or(z.literal("")),
  extras: z.array(z.string().max(60)).max(2).optional(),
  items: z
    .array(z.object({ bracelet: z.string().max(60), extras: z.array(z.string().max(60)).max(2).optional() }))
    .min(1)
    .max(5)
    .optional(),
  lang: z.enum(["en", "hi", "hn"]).optional(),
});

/** Preview a coupon at checkout. The real check happens again when the payment is created. */
export async function POST(req: Request) {
  if (!sameOrigin(req)) return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 403 });
  if (await rateLimited(`coupon:${clientIp(req)}`, 15, 10 * 60_000)) {
    return NextResponse.json({ ok: false, error: "Too many tries. Please wait a few minutes." }, { status: 429 });
  }
  const raw = await req.text();
  if (raw.length > 1024) return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 413 });
  let parsed;
  try {
    parsed = Body.safeParse(JSON.parse(raw));
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });
  }
  if (!parsed.success) return NextResponse.json({ ok: false, error: "That coupon code isn't valid." }, { status: 400 });
  const product = await getProduct("bracelet", parsed.data.bracelet);
  if (!product) return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });
  try {
    // Same price the checkout will charge: the whole cart, with each line's purposes.
    const lines = parsed.data.items?.length
      ? parsed.data.items.map((i) => ({ slug: i.bracelet, extras: i.extras ?? [] }))
      : [{ slug: product.slug, extras: (parsed.data.extras ?? []).filter((x) => x !== product.slug) }];
    const priced = await priceCart(lines);
    if (!priced.ok) return NextResponse.json({ ok: false, error: "Please choose your purposes again." }, { status: 400 });
    const { title, listInr, purposes } = priced.cart;
    const couponProduct = purposes.length === 1 ? { slug: product.slug, title, priceInr: listInr } : { slug: "cart", title, priceInr: listInr };
    const r = await checkCoupon(parsed.data.code, couponProduct, parsed.data.mobile || undefined, parsed.data.lang);
    return NextResponse.json(r, { status: r.ok ? 200 : 400, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[coupon]", e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false, error: uiFor(parsed.data.lang ?? "en").server.couponFailed }, { status: 500 });
  }
}
