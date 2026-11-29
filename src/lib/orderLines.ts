/**
 * One bracelet in an order: the bracelet, the purposes it carries (add-ons) and what that line costs.
 * Orders made before carts have no stored lines; they are read as one bracelet.
 */
export type OrderLine = { slug: string; title: string; extras: string[]; priceInr: number };

export function orderLines(o: {
  cart_lines?: OrderLine[] | null;
  bracelet_slug: string;
  bracelet_title: string;
  purposes?: string[];
  amount_paise: number;
  upgrade_paise?: number;
}): OrderLine[] {
  if (o.cart_lines?.length) return o.cart_lines;
  const purposes = o.purposes?.length ? o.purposes : [o.bracelet_slug];
  return [
    {
      slug: o.bracelet_slug,
      title: o.bracelet_title,
      extras: purposes.filter((s) => s !== o.bracelet_slug),
      priceInr: Math.round((o.amount_paise + (o.upgrade_paise ?? 0)) / 100),
    },
  ];
}

/** Splits a rupee amount over the lines in proportion to their price; the last line takes the rounding. */
export function splitAmount(lines: OrderLine[], totalInr: number): number[] {
  const sum = lines.reduce((s, l) => s + l.priceInr, 0) || 1;
  let left = totalInr;
  return lines.map((l, i) => {
    const v = i === lines.length - 1 ? left : Math.round((totalInr * l.priceInr) / sum);
    left -= v;
    return v;
  });
}
