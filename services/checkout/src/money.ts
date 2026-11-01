// Monetary computation rules (Checkout ICD v1.2 Table 6-7), in integer cents so there
// is no floating-point rounding. §5.1.1: amounts cross the API as decimal
// strings with two fractional digits in the store's base currency.
// Implements SRS v1.2 (docs/srs.md) FR-4.9 (prices, taxes, shipping costs,
// and final total in the order summary).

/** "15.78" -> 1578. */
export function toCents(amount: string): number {
  const match = /^(\d+)\.(\d{2})$/.exec(amount);
  if (!match) throw new Error(`not a two-place decimal amount: "${amount}"`);
  return Number(match[1]) * 100 + Number(match[2]);
}

/** 1578 -> "15.78". */
export function fromCents(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/**
 * `cents` × `rate` (a decimal string such as "0.08"), rounded half-up to the
 * nearest cent. The rate is scaled to an integer number of millionths so the
 * multiplication stays exact.
 */
export function applyRate(cents: number, rate: string): number {
  const [whole = '0', fraction = ''] = rate.split('.');
  const millionths = Number(whole) * 1_000_000 + Number(fraction.padEnd(6, '0').slice(0, 6));
  return Math.floor((cents * millionths + 500_000) / 1_000_000);
}

export interface PricedLine {
  quantity: number;
  /** Two-place decimal string. */
  unitPrice: string;
}

export interface Totals {
  subtotal: string;
  tax: string;
  shippingFee: string;
  total: string;
  currency: string;
}

/** Table 6-7 lineTotal: quantity × unitPrice. Exact in cents, so half-up rounding never applies. */
export function lineTotal(line: PricedLine): string {
  return fromCents(line.quantity * toCents(line.unitPrice));
}

/**
 * Table 6-7 totals for the summary (FR-4.9) and the order:
 *  - subtotal: the sum of all line totals.
 *  - tax: rounded half-up to 2 decimal places.
 *  - total: subtotal + tax + shippingFee; equal to the amount authorized and
 *    to payments.amount.
 * The ICD leaves the tax and shipping rules out of scope. Here, tax is the
 * configured TAX_RATE times the subtotal and shipping is the flat
 * SHIPPING_FEE; neither depends on the address yet.
 */
export function computeTotals(
  lines: PricedLine[],
  rules: { taxRate: string; shippingFee: string; currency: string },
): Totals {
  const subtotal = lines.reduce((sum, line) => sum + line.quantity * toCents(line.unitPrice), 0);
  const tax = applyRate(subtotal, rules.taxRate);
  const shipping = toCents(rules.shippingFee);
  return {
    subtotal: fromCents(subtotal),
    tax: fromCents(tax),
    shippingFee: fromCents(shipping),
    total: fromCents(subtotal + tax + shipping),
    currency: rules.currency,
  };
}
