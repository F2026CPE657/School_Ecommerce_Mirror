import { randomUUID } from 'node:crypto';

import type { PaymentMethodCode } from '../config.ts';

// The Payment Integration Adapter (Checkout ICD v1.2 §5.6; SDD §4.5.3). Implements
// SRS v1.2 (docs/srs.md) FR-4.6 (describe without charging), FR-4.7
// (authorize), FR-4.8 (void), and §3.6.3 (no card data handled). The Checkout/Order Service talks to the Payment Gateway only
// through the PaymentGateway interface below. The gateway is a stub in this
// release (SRS §2.5), so a real one can later be swapped in with
// configuration and adapter changes only. Only the payment token, amount,
// currency, an attempt or order identifier, and the gateway reference are
// exchanged; raw card data never passes through the adapter (§9.2,
// TC-SEC-004).
//
// §5.6.1 operations: describeToken, authorize, void (voidAuthorization).
// ICD v1.2 gaps:
//  - describeToken returns expiryMonth/expiryYear as well as brand and last4;
//    v1.2's output is { valid, brand, last4 }.
//  - authorize and void are keyed by the order ID, not by v1.2's checkout
//    attempt key (§5.6.2). PAYMENT_GATEWAY_* credentials don't exist yet,
//    since the stub needs none.
// Bare § references in this file are to the Checkout/Order Service ICD v1.2
// (docs/icd/checkout-order-service.md); TC numbers are STP v1.1.

/** What describeToken reports about a token: display attributes only, never card data (§9.2). */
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

/** §5.6.3: the token is unknown, expired, or already used (422 PAYMENT_TOKEN_INVALID). */
export class PaymentTokenInvalidError extends Error {
  constructor() {
    super('payment token invalid');
    this.name = 'PaymentTokenInvalidError';
  }
}

/** §5.6.3: the gateway declined; declineCategory goes in 402 PAYMENT_DECLINED's details. */
export class PaymentDeclinedError extends Error {
  readonly category: DeclineCategory;
  constructor(category: DeclineCategory) {
    super(`payment declined: ${category}`);
    this.name = 'PaymentDeclinedError';
    this.category = category;
  }
}

/** §5.6.3: connection failure, gateway 5xx, or open circuit (502 PAYMENT_GATEWAY_UNAVAILABLE). */
export class PaymentGatewayUnavailableError extends Error {
  constructor(message = 'payment gateway unavailable') {
    super(message);
    this.name = 'PaymentGatewayUnavailableError';
  }
}

/** §5.6.3: no response within PAYMENT_GATEWAY_TIMEOUT_MS (504 PAYMENT_GATEWAY_TIMEOUT). */
export class PaymentGatewayTimeoutError extends Error {
  constructor() {
    super('payment gateway timed out');
    this.name = 'PaymentGatewayTimeoutError';
  }
}

export interface PaymentGateway {
  /**
   * §5.6.1 describeToken, called by CHK-EXT-03: checks a client-side SDK
   * token and returns what may be displayed about it (FR-4.6).
   * Reserves no funds. Throws PaymentTokenInvalidError,
   * PaymentGatewayUnavailableError, or PaymentGatewayTimeoutError.
   */
  describeToken(paymentToken: string, method: PaymentMethodCode, signal: AbortSignal): Promise<PaymentMethodDetails>;
  /**
   * §5.6.1 authorize, called by CHK-EXT-05: reserves `amount` against the
   * token (FR-4.7). Throws
   * PaymentDeclinedError, PaymentTokenInvalidError,
   * PaymentGatewayUnavailableError, or PaymentGatewayTimeoutError.
   */
  authorize(request: AuthorizationRequest, signal: AbortSignal): Promise<{ gatewayReference: string }>;
  /**
   * FR-4.8, §5.6.1 void: releases any authorization made for `reference`; a
   * failure is only logged (§5.6.3).
   */
  voidAuthorization(reference: string): Promise<void>;
}

/**
 * The release stub for the Payment Gateway (Checkout ICD §2, §5.6): it simulates
 * tokenizing, authorizing, and voiding, with no network calls and no money
 * moving. The token's text picks the outcome,
 * following test_data/25_test_inputs_payment_gateway_mock.csv (on the
 * test-data branch; not in this tree):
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
 * Each 402 is 402 PAYMENT_DECLINED with the shown details.declineCategory
 * (§5.1 CHK-EXT-05; TC-CHK-011).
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
 * §5.6.2 timeout and circuit breaker: each call is bounded by
 * PAYMENT_GATEWAY_TIMEOUT_MS (504 on expiry). After `failureThreshold`
 * (default 5) consecutive failures or timeouts, calls fail immediately with
 * 502 PAYMENT_GATEWAY_UNAVAILABLE for `openForMs` (default 30 seconds), after
 * which one call is let through again (§8.1).
 * ICD v1.2 gap: v1.2 counts the 5 failures within a 60-second window; this
 * counts consecutive failures without a window.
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
