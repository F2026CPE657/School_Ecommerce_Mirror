/** A payment method code from PAYMENT_METHODS_ENABLED (OpenAPI PaymentMethodCode). */
export type PaymentMethodCode = 'CARD' | 'DIGITAL_WALLET';

/** Every payment method this service knows how to offer, with its display name. */
export const PAYMENT_METHOD_NAMES: Readonly<Record<PaymentMethodCode, string>> = {
  CARD: 'Credit or debit card',
  DIGITAL_WALLET: 'Digital wallet',
};

/** Business rules and limits, read once at startup (see configFromEnv). */
export interface CheckoutConfig {
  /** How long a checkout session lives after its last completed step (ICD §4.2). */
  sessionTtlSeconds: number;
  /** FR-4.5: the payment methods customers may choose, in display order. */
  paymentMethodsEnabled: PaymentMethodCode[];
  /** FR-4.7: sales tax as a decimal fraction of the subtotal, e.g. "0.08". */
  taxRate: string;
  /** FR-4.7: flat shipping fee per order, e.g. "5.00". */
  shippingFee: string;
  /** ICD §5.1.1: the store's base currency (ISO 4217). */
  currency: string;
  /** How long to wait for the Payment Gateway before answering 504. */
  paymentGatewayTimeoutMs: number;
  /** How long to wait for the address-validation service before marking UNVERIFIED. */
  addressValidationTimeoutMs: number;
}

export const DEFAULT_CONFIG: CheckoutConfig = {
  sessionTtlSeconds: 1800,
  paymentMethodsEnabled: ['CARD', 'DIGITAL_WALLET'],
  taxRate: '0.08',
  shippingFee: '5.00',
  currency: 'USD',
  paymentGatewayTimeoutMs: 10_000,
  addressValidationTimeoutMs: 3_000,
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
    addressValidationTimeoutMs: positiveInt(
      env,
      'ADDRESS_VALIDATION_TIMEOUT_MS',
      DEFAULT_CONFIG.addressValidationTimeoutMs,
    ),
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
