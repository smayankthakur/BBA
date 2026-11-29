import "server-only";
import { getBracelets } from "@/lib/server/catalog";
import { getContent } from "@/lib/server/content";
import { cartError, cartPurposes, lineInr, type CartLine } from "@/lib/cart";
import type { Tiers } from "@/lib/pricing";

export type PricedCart = {
  lines: CartLine[];
  purposes: string[];
  /** Titles joined, e.g. "Love + Career" */
  title: string;
  /** List price before any coupon */
  listInr: number;
  primary: string;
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
  for (const l of lines) {
    const base = byslug.get(l.slug);
    if (!base) return { ok: false, reason: "unknown" };
    for (const x of l.extras) {
      const add = byslug.get(x);
      if (!add?.inList) return { ok: false, reason: "unknown" };
    }
    listInr += lineInr(base.priceInr, l, tiers);
  }
  const purposes = cartPurposes(lines);
  const title = purposes.map((s) => byslug.get(s)!.title).join(" + ");
  return { ok: true, cart: { lines, purposes, title, listInr, primary: lines[0].slug } };
}
