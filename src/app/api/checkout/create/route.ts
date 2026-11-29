import { NextResponse } from "next/server";
import { langOfRequest } from "@/lib/server/lang";
import crypto from "node:crypto";
import { CheckoutSchema } from "@/lib/checkoutSchema";
import { createOrder, razorpayConfigured, razorpayKeyId } from "@/lib/server/razorpay";
import { insertOrder } from "@/lib/server/orders";
import { clientIp, rateLimited } from "@/lib/server/rateLimit";
import { getProduct } from "@/lib/server/catalog";
import { attributionFor } from "@/lib/server/partners";
import type { CartLine } from "@/lib/cart";
import { priceCart } from "@/lib/server/cartPricing";
import { uiFor } from "@/lib/i18n/ui";
import { checkCoupon } from "@/lib/server/coupons";
import { bhagyank, isValidDate, mulank } from "@/lib/numerology";
import { reserveCoupon } from "@/lib/server/coupons";
import { sameOrigin } from "@/lib/server/origin";
import { markFailed } from "@/lib/server/orders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 8 * 1024;

export async function POST(req: Request) {
  const Q = uiFor(langOfRequest(req)).server;
  if (!sameOrigin(req)) return NextResponse.json({ error: Q.checkDetails }, { status: 403 });
  if (!razorpayConfigured()) {
    return NextResponse.json({ error: Q.switchingOn }, { status: 503 });
  }
  if (await rateLimited(`create:${clientIp(req)}`, 10, 10 * 60_000)) {
    return NextResponse.json({ error: Q.tooMany }, { status: 429 });
  }
  const raw = await req.text();
  if (raw.length > MAX_BODY) return NextResponse.json({ error: "Request too large." }, { status: 413 });

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const parsed = CheckoutSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: Q.checkDetails, fields: parsed.error.flatten().fieldErrors }, { status: 400 });
  }
  const d = parsed.data;
  const M = uiFor(d.lang ?? "en").server;
  const product = await getProduct("bracelet", d.bracelet);
  const { day, month, year } = d.wearer;
  const quick = d.source === "quick";
  const hasDob = day !== undefined && month !== undefined && year !== undefined;
  // The reading asks everything up front; the quick order asks birth date and address after payment.
  if (!product || (hasDob ? !isValidDate(day, month, year) : !quick) || (!d.address && !quick)) {
    return NextResponse.json({ error: M.checkDetails }, { status: 400 });
  }

  // Price is decided here (products, purposes, coupon from the database), never by the browser.
  // A single bracelet is a cart of one line; the cart may hold several bracelets in one payment.
  const lines: CartLine[] = d.items?.length
    ? d.items.map((i) => ({ slug: i.bracelet, extras: i.extras ?? [] }))
    : [{ slug: product.slug, extras: (d.extras ?? []).filter((x) => x !== product.slug) }];
  if (lines[0].slug !== product.slug) return NextResponse.json({ error: M.choosePurposes }, { status: 400 });
  const priced = await priceCart(lines);
  if (!priced.ok) return NextResponse.json({ error: M.choosePurposes }, { status: 400 });
  const { purposes: purposeSlugs, title, listInr } = priced.cart;

  let couponCode: string | null = null;
  let discountInr = 0;
  if (d.coupon) {
    // A coupon with product limits applies to a one-bracelet cart only.
    const couponProduct = purposeSlugs.length === 1 ? { slug: product.slug, title, priceInr: listInr } : { slug: "cart", title, priceInr: listInr };
    const c = await checkCoupon(d.coupon, couponProduct, d.contact.mobile, d.lang).catch(() => ({ ok: false as const, error: M.couponFailed }));
    if (!c.ok) return NextResponse.json({ error: c.error, field: "coupon" }, { status: 400 });
    couponCode = c.code;
    discountInr = c.discountInr;
  }
  const amountPaise = (listInr - discountInr) * 100;
  const partner = await attributionFor(req, amountPaise).catch(() => null);
  const ref = `BBA-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const dob = hasDob ? `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}` : null;
  const m = hasDob ? mulank(day) : null;
  const b = hasDob ? bhagyank(day, month, year) : null;
  const address = d.address ?? { line1: "", line2: undefined, landmark: undefined, city: "", state: "", pincode: "" };
  const addr = [address.line1, address.line2, address.landmark, address.city, address.state, address.pincode]
    .filter(Boolean)
    .join(", ");

  // Razorpay notes: max 15 keys, 256 chars each. This is also the order record
  // when no database is configured.
  const cut = (s: string) => s.slice(0, 250);
  const notes: Record<string, string> = {
    ref,
    // (Razorpay allows 15 notes, so the coupon rides along with the bracelet.)
    bracelet: cut(
      [title, couponCode && `coupon ${couponCode} -Rs ${discountInr} (list Rs ${listInr})`, partner && `partner ${partner.code}`].filter(Boolean).join(" · "),
    ),
    wearer: cut(`${d.wearer.firstName} ${d.wearer.lastName ?? ""}`.trim()),
    dob: dob ?? "after payment",
    gender: d.wearer.gender ?? "not given yet",
    numbers: m ? `mulank ${m}, bhagyank ${b}` : "after payment",
    wrist: d.wearer.wrist,
    intentions: cut(d.intentions.join(", ")),
    deliver_to: cut(d.contact.deliveryName),
    mobile: d.contact.mobile,
    email: d.contact.email ?? "",
    address: cut(addr || "after payment"),
    gift: d.isGift ? cut(`yes${d.giftNote ? `: ${d.giftNote}` : ""}`) : "no",
    focus: cut(d.focus ?? ""),
    marketing: d.marketing ? "yes" : "no",
  };

  try {
    const order = await createOrder(amountPaise, ref, notes);
    await insertOrder({
      ref,
      status: "pending",
      bracelet_slug: priced.cart.primary,
      bracelet_title: title,
      amount_paise: amountPaise,
      wearer_first_name: d.wearer.firstName,
      wearer_last_name: d.wearer.lastName ?? "",
      wearer_dob: dob,
      wearer_gender: d.wearer.gender ?? "unspecified",
      mulank: m,
      bhagyank: b,
      wrist: d.wearer.wrist,
      intentions: d.intentions,
      focus: d.focus ?? null,
      is_gift: d.isGift,
      gift_note: d.giftNote ?? null,
      delivery_name: d.contact.deliveryName,
      mobile: d.contact.mobile,
      email: d.contact.email ?? null,
      address_line1: address.line1,
      address_line2: address.line2 ?? null,
      landmark: address.landmark ?? null,
      city: address.city,
      state: address.state,
      pincode: address.pincode,
      marketing_opt_in: d.marketing,
      terms_accepted_at: new Date().toISOString(),
      utm: d.utm ?? {},
      razorpay_order_id: order.id,
      coupon_code: couponCode,
      discount_paise: discountInr * 100,
      purposes: purposeSlugs,
      cart_lines: priced.cart.orderLines,
      partner_code: partner?.code ?? null,
      partner_kind: partner?.kind ?? null,
      partner_rate: partner?.rate ?? null,
      commission_paise: partner?.commissionPaise ?? 0,
      order_source: d.source ?? "reading",
      lang: d.lang ?? "en",
    });
    // Coupon uses are reserved after the row exists, so racing checkouts cannot both take the last use.
    if (couponCode && !(await reserveCoupon(couponCode, d.contact.mobile))) {
      await markFailed(order.id).catch(() => {});
      return NextResponse.json({ error: M.couponUsedUp, field: "coupon" }, { status: 400 });
    }

    return NextResponse.json({ orderId: order.id, keyId: razorpayKeyId(), amount: amountPaise, currency: "INR", ref });
  } catch (e) {
    // Nothing is returned to the browser unless the order row was written, so an unrecorded payment cannot start.
    console.error("[checkout] create failed", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: M.startFailed }, { status: 502 });
  }
}
