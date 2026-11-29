import { MAX_PURPOSES, priceFor, type Tiers } from "@/lib/pricing";

/**
 * The order cart: several bracelets paid in one payment, one wearer for all of them.
 * Each line is a bracelet plus its own add-on purposes (priced per line).
 * A bracelet can appear once in the whole cart, as a main bracelet or as an add-on.
 */
export type CartLine = { slug: string; extras: string[] };

export const MAX_LINES = 5;

/** Price of one cart line: its bracelet with the purposes it carries. */
export const lineInr = (basePriceInr: number, line: CartLine, tiers: Tiers) => priceFor(basePriceInr, 1 + line.extras.length, tiers);

/** Every bracelet in the cart, in order, each once. */
export function cartPurposes(lines: CartLine[]): string[] {
  return [...new Set(lines.flatMap((l) => [l.slug, ...l.extras]))];
}

/** Null when the cart is valid, else a short reason (for the server and the sheet). */
export function cartError(lines: CartLine[]): "empty" | "too-many" | "too-many-purposes" | "duplicate" | null {
  if (lines.length === 0) return "empty";
  if (lines.length > MAX_LINES) return "too-many";
  const seen = new Set<string>();
  for (const l of lines) {
    if (l.extras.length > MAX_PURPOSES - 1) return "too-many-purposes";
    for (const s of [l.slug, ...l.extras]) {
      if (seen.has(s)) return "duplicate";
      seen.add(s);
    }
  }
  return null;
}
