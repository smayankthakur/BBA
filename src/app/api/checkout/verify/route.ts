import { NextResponse } from "next/server";
import { langOfRequest } from "@/lib/server/lang";
import { uiFor } from "@/lib/i18n/ui";
import { VerifySchema } from "@/lib/checkoutSchema";
import { fetchPayment, razorpayConfigured, verifyPaymentSignature } from "@/lib/server/razorpay";
import { markPaid, orderAmount } from "@/lib/server/orders";
import { notifyStaffOfPaidOrder } from "@/lib/server/staffNotify";
import { notifyCustomerPaid } from "@/lib/server/notify";
import { clientIp, rateLimited } from "@/lib/server/rateLimit";
import { fetchOrderAmount } from "@/lib/server/razorpay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const Q = uiFor(langOfRequest(req)).server;
  if (!razorpayConfigured()) return NextResponse.json({ error: Q.switchingOn }, { status: 503 });
  if (await rateLimited(`verify:${clientIp(req)}`, 20, 10 * 60_000)) {
    return NextResponse.json({ error: Q.tooMany }, { status: 429 });
  }
  const raw = await req.text();
  if (raw.length > 2048) return NextResponse.json({ error: "Request too large." }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const parsed = VerifySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: Q.verifyFailed }, { status: 400 });
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = parsed.data;

  // 1) Signature from Razorpay Checkout must match our secret.
  if (!verifyPaymentSignature(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
    return NextResponse.json({ error: Q.verifyFailed }, { status: 400 });
  }
  // 2) Double-check the payment with Razorpay: right order, right amount, captured/authorized.
  try {
    const p = await fetchPayment(razorpay_payment_id);
    const okStatus = p.status === "captured" || p.status === "authorized";
    // The amount must match what our server set when it created this order.
    const expected = (await orderAmount(razorpay_order_id).catch(() => null)) ?? (await fetchOrderAmount(razorpay_order_id));
    if (p.order_id !== razorpay_order_id || !expected || p.amount !== expected || p.currency !== "INR" || !okStatus) {
      return NextResponse.json({ error: Q.verifyFailed }, { status: 400 });
    }
    // If the database write fails, report it: the webhook will retry, and the customer is not shown success before the order is recorded.
    const mainOrderId = await markPaid(razorpay_order_id, razorpay_payment_id, p.method);
    await notifyStaffOfPaidOrder(mainOrderId).catch((e) =>
      console.error("[checkout] staff email failed", e instanceof Error ? e.message : e),
    );
    // Only for the first payment (a top-up is a different Razorpay order).
    if (mainOrderId === razorpay_order_id) await notifyCustomerPaid(mainOrderId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[checkout] verify failed", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: Q.verifyLater }, { status: 502 });
  }
}
