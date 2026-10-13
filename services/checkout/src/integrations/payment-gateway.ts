import { randomUUID } from 'node:crypto';

import type { PaymentMethodCode } from '../config.ts';

// The Payment Gateway (ICD §5.6). Checkout talks to it only through the
// PaymentGateway interface below, so the stub used today can be replaced by
// a real gateway adapter without touching the checkout routes.

/** Display attributes the gateway reports for a token; never card data. */
export interface PaymentMethodDetails {
  method: PaymentMethodCode;
  brand?: string;
  last4?: string;
  expiryMonth?: number;
  expiryYear?: number;
}

export interface AuthorizationRequest {
  paymentToken: string;
  /** Two-place decimal string; the order total (FR-4.7). */
  amount: string;
  currency: string;
  /** Our order ID, so the gateway can de-duplicate and we can void by it. */
  reference: string;
}

export type DeclineCategory = 'INSUFFICIENT_FUNDS' | 'CARD_EXPIRED' | 'DO_NOT_HONOR' | 'OTHER';

/** The token is unknown, expired, or already used (422 PAYMENT_TOKEN_INVALID). */
export class PaymentTokenInvalidError extends Error {
  constructor() {
    super('payment token invalid');
    this.name = 'PaymentTokenInvalidError';
  }
}

/** The gateway declined the authorization (402 PAYMENT_DECLINED). */
export class PaymentDeclinedError extends Error {
  readonly category: DeclineCategory;
  constructor(category: DeclineCategory) {
    super(`payment declined: ${category}`);
    this.name = 'PaymentDeclinedError';
    this.category = category;
  }
}

/** The gateway is unreachable or the circuit breaker is open (502). */
export class PaymentGatewayUnavailableError extends Error {
  constructor(message = 'payment gateway unavailable') {
    super(message);
    this.name = 'PaymentGatewayUnavailableError';
  }
}

/** The gateway did not answer within PAYMENT_GATEWAY_TIMEOUT_MS (504). */
export class PaymentGatewayTimeoutError extends Error {
  constructor() {
    super('payment gateway timed out');
    this.name = 'PaymentGatewayTimeoutError';
  }
}

export interface PaymentGateway {
  /**
   * Checks a client-side SDK token and returns what may be displayed about
   * it (FR-4.5). Reserves no funds. Throws PaymentTokenInvalidError,
   * PaymentGatewayUnavailableError, or PaymentGatewayTimeoutError.
   */
  describeToken(paymentToken: string, method: PaymentMethodCode, signal: AbortSignal): Promise<PaymentMethodDetails>;
  /**
   * Authorizes `amount` against the token (FR-4.6). Throws
   * PaymentDeclinedError, PaymentTokenInvalidError,
   * PaymentGatewayUnavailableError, or PaymentGatewayTimeoutError.
   */
  authorize(request: AuthorizationRequest, signal: AbortSignal): Promise<{ gatewayReference: string }>;
  /** Releases any authorization made for `reference`, best effort. */
  voidAuthorization(reference: string): Promise<void>;
}

/**
 * A stand-in for the real Payment Gateway, for development and tests. No
 * network calls and no money moves. The token's text picks the outcome,
 * following test_data/25_test_inputs_payment_gateway_mock.csv:
 *
 * | Token contains              | describeToken    | authorize                        |
 * |-----------------------------|------------------|----------------------------------|
 * | `invalid`                   | 422 token invalid | 422 token invalid               |
 * | `unavailable`               | 502 unavailable  | 502 unavailable                  |
 * | `decline_insufficient_funds`| accepted         | 402 INSUFFICIENT_FUNDS (TC-INT-002) |
 * | `decline_expired`           | accepted         | 402 CARD_EXPIRED                 |
 * | `decline_do_not_honor`      | accepted         | 402 DO_NOT_HONOR                 |
 * | `decline` (other)           | accepted         | 402 OTHER                        |
 * | `timeout`                   | accepted         | never answers -> 504 (TC-INT-002) |
 * | anything else               | accepted         | authorized (TC-INT-001)          |
 *
 * Tokens containing `mastercard` report a Mastercard ending 5454; all others
 * a Visa ending 4242.
 */
export function createStubPaymentGateway(): PaymentGateway & { voided: string[] } {
  const voided: string[] = [];
  return {
    voided,
    async describeToken(paymentToken, method) {
      if (paymentToken.includes('invalid')) throw new PaymentTokenInvalidError();
      if (paymentToken.includes('unavailable')) throw new PaymentGatewayUnavailableError();
      if (method === 'DIGITAL_WALLET') return { method };
      const mastercard = paymentToken.includes('mastercard');
      return {
        method,
        brand: mastercard ? 'MASTERCARD' : 'VISA',
        last4: mastercard ? '5454' : '4242',
        expiryMonth: 12,
        expiryYear: 2030,
      };
    },
    async authorize({ paymentToken }, signal) {
      if (paymentToken.includes('invalid')) throw new PaymentTokenInvalidError();
      if (paymentToken.includes('unavailable')) throw new PaymentGatewayUnavailableError();
      if (paymentToken.includes('decline_insufficient_funds')) throw new PaymentDeclinedError('INSUFFICIENT_FUNDS');
      if (paymentToken.includes('decline_expired')) throw new PaymentDeclinedError('CARD_EXPIRED');
      if (paymentToken.includes('decline_do_not_honor')) throw new PaymentDeclinedError('DO_NOT_HONOR');
      if (paymentToken.includes('decline')) throw new PaymentDeclinedError('OTHER');
      if (paymentToken.includes('timeout')) {
        // Hang until the caller's timeout aborts us, like an unresponsive gateway.
        await new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new PaymentGatewayTimeoutError()), { once: true });
        });
      }
      return { gatewayReference: `gw_stub_${randomUUID().replaceAll('-', '').slice(0, 16)}` };
    },
    async voidAuthorization(reference) {
      voided.push(reference);
    },
  };
}

export interface ResilienceOptions {
  /** PAYMENT_GATEWAY_TIMEOUT_MS. */
  timeoutMs: number;
  /** Consecutive unavailable/timeout failures that open the circuit. */
  failureThreshold?: number;
  /** How long the circuit stays open before letting a call through again. */
  openForMs?: number;
  now?: () => number;
}

/**
 * Wraps a gateway with a per-call timeout and a circuit breaker (OpenAPI
 * 502/504 responses). After `failureThreshold` consecutive outages, calls fail
 * fast with PaymentGatewayUnavailableError for `openForMs`, instead of making
 * every customer wait out the timeout.
 */
export function withResilience(gateway: PaymentGateway, options: ResilienceOptions): PaymentGateway {
  const { timeoutMs, failureThreshold = 5, openForMs = 30_000, now = Date.now } = options;
  let consecutiveFailures = 0;
  let openUntil = 0;

  async function call<T>(outer: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (now() < openUntil) throw new PaymentGatewayUnavailableError('payment gateway circuit breaker is open');

    const controller = new AbortController();
    outer.addEventListener('abort', () => controller.abort(), { once: true });
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new PaymentGatewayTimeoutError());
      }, timeoutMs);
    });
    try {
      const result = await Promise.race([work(controller.signal), timedOut]);
      consecutiveFailures = 0;
      return result;
    } catch (err) {
      if (err instanceof PaymentGatewayUnavailableError || err instanceof PaymentGatewayTimeoutError) {
        consecutiveFailures += 1;
        if (consecutiveFailures >= failureThreshold) openUntil = now() + openForMs;
      } else {
        // A decline or bad token is a healthy gateway answering.
        consecutiveFailures = 0;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    describeToken: (token, method, signal) => call(signal, (inner) => gateway.describeToken(token, method, inner)),
    authorize: (request, signal) => call(signal, (inner) => gateway.authorize(request, inner)),
    voidAuthorization: (reference) => gateway.voidAuthorization(reference),
  };
}
