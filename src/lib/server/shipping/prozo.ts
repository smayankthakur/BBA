import "server-only";
import { orderLines, splitAmount } from "@/lib/orderLines";
import type { AdminOrder } from "../orders";
import type { ShipResult, ShippingProvider } from "./types";

/**
 * Prozo (ProShip) B2C API. Environment:
 *   PROZO_USERNAME, PROZO_PASSWORD          API login (staging or production)
 *   PROZO_API_BASE                          default https://proship.prozo.com
 *                                           staging: https://proshipdev.prozo.com
 *   PROZO_PICKUP_NAME, PROZO_PICKUP_PHONE, PROZO_PICKUP_ADDRESS, PROZO_PICKUP_CITY,
 *   PROZO_PICKUP_STATE, PROZO_PICKUP_PINCODE, PROZO_PICKUP_EMAIL, PROZO_GSTIN (optional)
 *                                           the warehouse the courier collects from
 *   PROZO_TRACKING_URL                      optional link with {awb} for customers
 *   SHIP_WEIGHT_KG, SHIP_LENGTH_CM, SHIP_BREADTH_CM, SHIP_HEIGHT_CM  parcel size
 *
 * Calls used: auth/signin, order/create, tools/refresh/url (label).
 */
const BASE = (process.env.PROZO_API_BASE || "https://proship.prozo.com").replace(/\/+$/, "");
const env = (k: string) => process.env[k]?.trim() ?? "";
const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

/** Same parcel defaults as the other providers (one bracelet box). */
const parcel = () => ({
  weightKg: num(process.env.SHIP_WEIGHT_KG, 0.15),
  lengthCm: num(process.env.SHIP_LENGTH_CM, 12),
  breadthCm: num(process.env.SHIP_BREADTH_CM, 10),
  heightCm: num(process.env.SHIP_HEIGHT_CM, 5),
});

type Tok = { token: string; until: number };
const g = globalThis as unknown as { __bbaProzo?: Tok };

function pickup() {
  return {
    from_name: env("PROZO_PICKUP_NAME"),
    from_phone_number: env("PROZO_PICKUP_PHONE"),
    from_address: env("PROZO_PICKUP_ADDRESS"),
    from_addressline: env("PROZO_PICKUP_ADDRESS"),
    from_city: env("PROZO_PICKUP_CITY"),
    from_state: env("PROZO_PICKUP_STATE"),
    from_pincode: env("PROZO_PICKUP_PINCODE"),
    from_country: "IN",
    from_email: env("PROZO_PICKUP_EMAIL"),
    gstin: env("PROZO_GSTIN") || undefined,
  };
}

const pickupReady = () => {
  const p = pickup();
  return !!(p.from_name && p.from_phone_number && p.from_addressline && p.from_city && p.from_state && /^[1-9]\d{5}$/.test(p.from_pincode));
};

async function token(force = false): Promise<string> {
  if (!force && g.__bbaProzo && g.__bbaProzo.until > Date.now()) return g.__bbaProzo.token;
  const res = await fetch(`${BASE}/api/auth/signin`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: env("PROZO_USERNAME"), password: env("PROZO_PASSWORD") }),
    signal: AbortSignal.timeout(15_000),
  });
  const d = (await res.json().catch(() => ({}))) as { accessToken?: string };
  if (!res.ok || !d.accessToken) throw new Error(`Prozo login failed (${res.status})`);
  // Refreshed well before any expiry; a 401 forces a new login.
  g.__bbaProzo = { token: d.accessToken, until: Date.now() + 6 * 3600_000 };
  return d.accessToken;
}

async function call<T>(path: string, body: unknown, retried = false): Promise<T> {
  const t = await token(retried);
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  if (res.status === 401 && !retried) {
    g.__bbaProzo = undefined;
    return call<T>(path, body, true);
  }
  const d = (await res.json().catch(() => ({}))) as T & { meta?: { message?: string; success?: boolean }; message?: string };
  if (!res.ok || d.meta?.success === false) {
    throw new Error(`Prozo ${path}: ${d.meta?.message ?? d.message ?? res.status}`);
  }
  return d;
}

/** Customer-facing link for an AWB, from PROZO_TRACKING_URL ({awb} is replaced). */
function trackingFor(awb: string): string {
  const t = env("PROZO_TRACKING_URL");
  return t.includes("{awb}") && /^https:\/\//.test(t) ? t.replaceAll("{awb}", encodeURIComponent(awb)) : "";
}

export const prozo: ShippingProvider = {
  id: "prozo",
  name: "Prozo (ProShip)",
  configured: () => !!(env("PROZO_USERNAME") && env("PROZO_PASSWORD") && pickupReady()),
  trackingUrl: (awb) => trackingFor(awb),

  async createShipment(o: AdminOrder): Promise<ShipResult> {
    if (!pickupReady()) throw new Error("Prozo pickup details are incomplete (see the PROZO_PICKUP_* variables).");
    const name = (o.delivery_name || o.wearer_first_name).trim();
    const amount = Math.round((o.amount_paise + (o.upgrade_paise ?? 0)) / 100);
    const lines = orderLines(o);
    const parts = splitAmount(lines, amount);
    const p = parcel();
    const address = [o.address_line1, o.address_line2, o.landmark].filter(Boolean).join(", ");
    const created = await call<{
      result?: { id?: string; orderId?: string; awb_number?: string | number; courier_id?: { name?: string }; label_url?: string };
    }>("/api/order/create", {
      reverse: false,
      order_type: "Forward Shipment",
      item_list: lines.map((l, i) => ({
        units: 1,
        tax: 0,
        hsn: "7117",
        item_name: `${l.title} crystal bracelet`,
        sku_id: `BBA-${l.slug}`.slice(0, 50),
        item_url: "NA",
        selling_price: parts[i],
      })),
      pickup_details: pickup(),
      delivery_details: {
        to_name: name,
        to_phone_number: o.mobile,
        to_address: address,
        to_addressline: address,
        to_country: "IN",
        to_email: o.email || "",
        to_pincode: o.pincode,
        to_city: o.city,
        to_state: o.state,
      },
      customer_detail: {
        to_email: o.email || "",
        to_address: address,
        to_city: o.city,
        to_country: "IN",
        to_state: o.state,
      },
      // Weight unit is grams in this payload; confirm with Prozo before going live.
      shipment_detail: [{ item_breadth: p.breadthCm, item_length: p.lengthCm, item_height: p.heightCm, item_weight: Math.round(p.weightKg * lines.length * 1000) }],
      invoice_value: amount,
      cod_amount: 0,
      client_order_id: o.ref,
      is_reverse: false,
      transaction_charge: 0,
      giftwrap_charge: 0,
      payment_mode: "PREPAID",
      reference: o.ref,
      channel_name: "WMS", // value from Prozo's sample request; confirm with Prozo
    });
    const r = created.result;
    const awb = r?.awb_number != null ? String(r.awb_number) : "";
    if (!awb) throw new Error("Prozo created the order but didn't return an AWB yet. Check the order in ProShip, then add the AWB by hand.");
    // The label is best effort: a failure here doesn't undo the booking.
    const label = await call<{ LABEL?: string }>("/api/tools/refresh/url", { awbNumber: awb, docType: "LABEL" }).catch(() => ({ LABEL: undefined }));
    return {
      provider: "prozo",
      providerOrderId: r?.orderId ?? r?.id ?? null,
      shipmentId: awb,
      awb,
      courier: r?.courier_id?.name ?? "Prozo",
      labelUrl: label.LABEL ?? r?.label_url ?? null,
      trackingUrl: trackingFor(awb),
    };
  },

  async label(shipmentId: string) {
    const d = await call<{ LABEL?: string }>("/api/tools/refresh/url", { awbNumber: shipmentId, docType: "LABEL" });
    return d.LABEL ?? null;
  },
};
