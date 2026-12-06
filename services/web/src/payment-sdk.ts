/**
 * The payment provider's browser SDK (Checkout ICD §9.2): card details go to
 * the provider, which returns a single-use token; only the token is sent to
 * FreshCart (CHK-EXT-03), so card data never reaches our servers.
 *
 * There is no real provider yet: the Checkout Service runs a stub gateway that
 * decides from the token's text (services/checkout/README.md, "Stubs for
 * external services"). `stubPaymentSdk` is its browser half. It checks the
 * card the way a real SDK would and maps the test cards below to tokens the
 * stub understands. Replace it with the real SDK when there is one.
 */

export interface CardDetails {
  number: string;
  /** "MM/YY" */
  expiry: string;
  cvc: string;
  name: string;
}

export interface PaymentSdk {
  /** Resolves with a single-use token, or rejects with a CardError. */
  tokenizeCard(card: CardDetails): Promise<string>;
  /** The digital-wallet flow (a pop-up from the provider, in real life). */
  walletToken(): Promise<string>;
}

/** Problems with the card, keyed by field (number, expiry, cvc, name). */
export class CardError extends Error {
  readonly fields: Partial<Record<keyof CardDetails, string>>;

  constructor(fields: Partial<Record<keyof CardDetails, string>>) {
    super('Check your card details.');
    this.name = 'CardError';
    this.fields = fields;
  }
}

/** Test cards for the stub gateway: what each one does at checkout. */
export const TEST_CARDS: readonly { number: string; outcome: string; token: string }[] = [
  { number: '4242 4242 4242 4242', outcome: 'Approved (Visa)', token: 'tok_visa' },
  { number: '5454 5454 5454 5454', outcome: 'Approved (Mastercard)', token: 'tok_mastercard' },
  { number: '4000 0000 0000 9995', outcome: 'Declined: insufficient funds', token: 'tok_decline_insufficient_funds' },
  { number: '4000 0000 0000 0069', outcome: 'Declined: expired card', token: 'tok_decline_expired' },
  { number: '4000 0000 0000 0002', outcome: 'Declined by the bank', token: 'tok_decline_do_not_honor' },
  { number: '4000 0000 0000 0119', outcome: 'Payment provider unavailable', token: 'tok_unavailable' },
];

/** Every problem with the card; empty means it looks usable. */
export function cardProblems(card: CardDetails, now = new Date()): Partial<Record<keyof CardDetails, string>> {
  const problems: Partial<Record<keyof CardDetails, string>> = {};
  const digits = card.number.replace(/[\s-]/g, '');
  if (!/^\d{12,19}$/.test(digits) || !luhn(digits)) problems.number = 'Enter a valid card number.';

  const expiry = /^(\d{2})\s*\/\s*(\d{2})$/.exec(card.expiry.trim());
  const month = Number(expiry?.[1]);
  if (!expiry || month < 1 || month > 12) problems.expiry = 'Enter the expiry date as MM/YY.';
  else {
    const year = 2000 + Number(expiry[2]);
    // A card is good through the last day of its expiry month.
    if (year < now.getFullYear() || (year === now.getFullYear() && month < now.getMonth() + 1)) {
      problems.expiry = 'This card has expired.';
    }
  }

  if (!/^\d{3,4}$/.test(card.cvc.trim())) problems.cvc = 'Enter the 3 or 4 digit security code.';
  if (!card.name.trim()) problems.name = 'Enter the name on the card.';
  return problems;
}

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Mastercard numbers start 51-55 or 2221-2720. */
function isMastercard(digits: string): boolean {
  const two = Number(digits.slice(0, 2));
  const four = Number(digits.slice(0, 4));
  return (two >= 51 && two <= 55) || (four >= 2221 && four <= 2720);
}

/** A unique-looking token, so each attempt is distinct, as with a real SDK. */
function token(base: string): string {
  return `${base}_${Math.random().toString(36).slice(2, 10)}`;
}

export const stubPaymentSdk: PaymentSdk = {
  async tokenizeCard(card) {
    const problems = cardProblems(card);
    if (Object.keys(problems).length > 0) throw new CardError(problems);
    const digits = card.number.replace(/[\s-]/g, '');
    const test = TEST_CARDS.find((c) => c.number.replace(/\s/g, '') === digits);
    // Any other valid number is approved, as a Mastercard if it is in a
    // Mastercard range and as a Visa otherwise.
    const base = test?.token ?? (isMastercard(digits) ? 'tok_mastercard' : 'tok_visa');
    // A real provider knows the card's last 4 from the token; the stub gateway
    // reads them from this marker, so the review shows the card entered.
    return token(`${base}_last4_${digits.slice(-4)}`);
  },
  async walletToken() {
    return token('tok_wallet');
  },
};
