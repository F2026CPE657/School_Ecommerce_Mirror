// Checkout configuration read from environment variables (SRS v1.2,
// docs/srs.md §3.5). Implements FR-4.5 in part: the set of payment methods
// offered is configured here. Also the §5.6.2 payment-gateway timeout and
// circuit-breaker thresholds (SRS §3.6.1).
// "ICD" and bare § and Table references here are to the Checkout/Order
// Service ICD v1.2 (docs/icd/checkout-order-service.md).

/** A payment method code from PAYMENT_METHODS_ENABLED (ICD v1.2 CHK-EXT-02, Table 6-5 method). */
export type PaymentMethodCode = 'CARD' | 'DIGITAL_WALLET';

/** Every payment method this service knows how to offer, with its display name. */
export const PAYMENT_METHOD_NAMES: Readonly<Record<PaymentMethodCode, string>> = {
  CARD: 'Credit or debit card',
  DIGITAL_WALLET: 'Digital wallet',
};

/** Business rules and limits, read once at startup (see configFromEnv). */
export interface CheckoutConfig {
  /** CHECKOUT_SESSION_TTL_SECONDS: session lifetime after its most recent successful step (§4.2). */
  sessionTtlSeconds: number;
  /** PAYMENT_METHODS_ENABLED (FR-4.5, CHK-EXT-02): the methods offered, in display order. */
  paymentMethodsEnabled: PaymentMethodCode[];
  /** Table 6-7 tax rule (out of ICD scope): a fraction of the subtotal, e.g. "0.08". */
  taxRate: string;
  /** Table 6-7 shipping rule (out of ICD scope): a flat fee per order, e.g. "5.00". */
  shippingFee: string;
  /** §5.1.1: the store's base currency (ISO 4217). */
  currency: string;
  /** PAYMENT_GATEWAY_TIMEOUT_MS (§5.6.2, default 10,000): per gateway call; then 504. */
  paymentGatewayTimeoutMs: number;
  /** PAYMENT_GATEWAY_CB_FAILURES (§5.6.2, default 5): failures within the window that open the breaker. */
  paymentGatewayCbFailures: number;
  /** PAYMENT_GATEWAY_CB_WINDOW_MS (§5.6.2, default 60,000): the window those failures are counted in. */
  paymentGatewayCbWindowMs: number;
  /** PAYMENT_GATEWAY_CB_OPEN_MS (§5.6.2, default 30,000): how long the breaker stays open before half-opening. */
  paymentGatewayCbOpenMs: number;
}

export const DEFAULT_CONFIG: CheckoutConfig = {
  sessionTtlSeconds: 1800,
  paymentMethodsEnabled: ['CARD', 'DIGITAL_WALLET'],
  taxRate: '0.08',
  shippingFee: '5.00',
  currency: 'USD',
  paymentGatewayTimeoutMs: 10_000,
  paymentGatewayCbFailures: 5,
  paymentGatewayCbWindowMs: 60_000,
  paymentGatewayCbOpenMs: 30_000,
};

/**
 * Reads the configuration from environment variables, falling back to
 * DEFAULT_CONFIG. Throws on a malformed value so a bad setting stops the
 * service at startup rather than on the first checkout.
 */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): CheckoutConfig {
  return {
    sessionTtlSeconds: positiveInt(env, 'CHECKOUT_SESSION_TTL_SECONDS', DEFAULT_CONFIG.sessionTtlSeconds),
    paymentMethodsEnabled: paymentMethods(env.PAYMENT_METHODS_ENABLED),
    taxRate: decimal(env, 'TAX_RATE', DEFAULT_CONFIG.taxRate, /^(0(\.\d{1,6})?|1(\.0{1,6})?)$/),
    shippingFee: decimal(env, 'SHIPPING_FEE', DEFAULT_CONFIG.shippingFee, /^\d+\.\d{2}$/),
    currency: decimal(env, 'STORE_CURRENCY', DEFAULT_CONFIG.currency, /^[A-Z]{3}$/),
    paymentGatewayTimeoutMs: positiveInt(env, 'PAYMENT_GATEWAY_TIMEOUT_MS', DEFAULT_CONFIG.paymentGatewayTimeoutMs),
    paymentGatewayCbFailures: positiveInt(env, 'PAYMENT_GATEWAY_CB_FAILURES', DEFAULT_CONFIG.paymentGatewayCbFailures),
    paymentGatewayCbWindowMs: positiveInt(env, 'PAYMENT_GATEWAY_CB_WINDOW_MS', DEFAULT_CONFIG.paymentGatewayCbWindowMs),
    paymentGatewayCbOpenMs: positiveInt(env, 'PAYMENT_GATEWAY_CB_OPEN_MS', DEFAULT_CONFIG.paymentGatewayCbOpenMs),
  };
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) throw new Error(`${name} must be a positive integer, got "${raw}"`);
  return Number(raw);
}

function decimal(env: NodeJS.ProcessEnv, name: string, fallback: string, pattern: RegExp): string {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!pattern.test(raw)) throw new Error(`${name} has an invalid value "${raw}"`);
  return raw;
}

function paymentMethods(raw: string | undefined): PaymentMethodCode[] {
  if (raw === undefined || raw.trim() === '') return [...DEFAULT_CONFIG.paymentMethodsEnabled];
  const codes = raw.split(',').map((code) => code.trim().toUpperCase());
  for (const code of codes) {
    if (!(code in PAYMENT_METHOD_NAMES)) {
      throw new Error(`PAYMENT_METHODS_ENABLED: unknown payment method "${code}"`);
    }
  }
  return [...new Set(codes)] as PaymentMethodCode[];
}
