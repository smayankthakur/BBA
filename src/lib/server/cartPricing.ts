import "server-only";
import { getBracelets } from "@/lib/server/catalog";
import { getContent } from "@/lib/server/content";
import { cartError, cartPurposes, lineInr, type CartLine } from "@/lib/cart";
import type { Tiers } from "@/lib/pricing";
import type { OrderLine } from "@/lib/orderLines";

export type PricedCart = {
  lines: CartLine[];
  purposes: string[];
  /** Titles joined, e.g. "Love + Career" */
  title: string;
  /** List price before any coupon */
  listInr: number;
  primary: string;
  /** Each bracelet with its title and price, stored on the order */
  orderLines: OrderLine[];
};

/**
 * Prices a cart on the server from the database. The browser's numbers are never trusted.
 * Returns null with a reason when a line is unknown, not for sale, or breaks the cart rules.
 */
export async function priceCart(input: CartLine[]): Promise<{ ok: true; cart: PricedCart } | { ok: false; reason: string }> {
  const lines = input.map((l) => ({ slug: l.slug, extras: [...new Set(l.extras)] }));
  const bad = cartError(lines);
  if (bad) return { ok: false, reason: bad };
  const [all, settings] = await Promise.all([getBracelets(), getContent("settings")]);
  const byslug = new Map(all.map((b) => [b.slug, b]));
  const tiers: Tiers = [settings.defaultPrice, settings.price2, settings.price3];
  let listInr = 0;
  const orderLines: OrderLine[] = [];
  for (const l of lines) {
    const base = byslug.get(l.slug);
    if (!base) return { ok: false, reason: "unknown" };
    for (const x of l.extras) {
      const add = byslug.get(x);
      if (!add?.inList) return { ok: false, reason: "unknown" };
    }
    const priceInr = lineInr(base.priceInr, l, tiers);
    listInr += priceInr;
    const title = [base.title, ...l.extras.map((x) => byslug.get(x)!.title)].join(" + ");
    orderLines.push({ slug: l.slug, title, extras: l.extras, priceInr });
  }
  const purposes = cartPurposes(lines);
  const title = purposes.map((s) => byslug.get(s)!.title).join(" + ");
  return { ok: true, cart: { lines, purposes, title, listInr, primary: lines[0].slug, orderLines } };
}
