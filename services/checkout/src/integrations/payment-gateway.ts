import { createHash, randomUUID } from 'node:crypto';

// The Payment Integration Adapter (Checkout ICD v1.2 §5.6; SDD §4.5.3).
// Implements SRS v1.2 (docs/srs.md) FR-4.6 (describe without charging),
// FR-4.7 (authorize), FR-4.8 (void), and §3.6.3 (no card data handled). The
// Checkout/Order Service talks to the Payment Gateway only through the
// PaymentGateway interface below. The gateway is a stub in this release (SRS
// §2.5), so a real one can later be swapped in with configuration and adapter
// changes only. Only the payment token, amount, currency, the checkout
// attempt key or order identifier, and the gateway reference are exchanged;
// raw card data never passes through the adapter (§5.6.2, §9.2, TC-SEC-004).
// PAYMENT_GATEWAY_* credentials don't exist yet, since the stub needs none.
// Bare § references in this file are to the Checkout/Order Service ICD v1.2
// (docs/icd/checkout-order-service.md); TC numbers are STP v1.1.

/** §5.6.1 describeToken output: display attributes only (no expiry date, §9.2). */
export interface TokenDescription {
  valid: boolean;
  brand: string | null;
  last4: string | null;
}

/** §5.6.1 authorize input. */
export interface AuthorizationRequest {
  /** §5.6.2: the gateway idempotency key for this confirmation attempt (see checkoutAttemptKey). */
  checkoutAttemptKey: string;
  /** Two-place decimal string; the order total (FR-4.7). */
  amount: string;
  currency: string;
  paymentToken: string;
}

export type DeclineCategory = 'INSUFFICIENT_FUNDS' | 'CARD_EXPIRED' | 'DO_NOT_HONOR' | 'OTHER';

/**
 * §5.6.1 authorize output. A decline is a normal result (approved = false
 * with a declineCategory), not an exception.
 */
export interface AuthorizationResult {
  approved: boolean;
  gatewayReference: string | null;
  declineCategory: DeclineCategory | null;
}

/**
 * §5.6.1 void input: the checkout attempt key (a void issued by CHK-EXT-05)
 * or the order ID (CHK-INT-01, once an order exists), plus the gateway
 * reference if known.
 */
export type VoidRequest =
  | { checkoutAttemptKey: string; gatewayReference: string | null }
  | { orderId: string; gatewayReference: string | null };

/** §5.6.3: the token is unknown, expired, or already used (422 PAYMENT_TOKEN_INVALID). */
export class PaymentTokenInvalidError extends Error {
  constructor() {
    super('payment token invalid');
    this.name = 'PaymentTokenInvalidError';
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

/**
 * §5.6.1 adapter operations. Per §5.6.1 the adapter raises an error only for
 * TIMEOUT (PaymentGatewayTimeoutError), UNAVAILABLE, including an open
 * circuit breaker (PaymentGatewayUnavailableError), and PAYMENT_TOKEN_INVALID
 * (PaymentTokenInvalidError). `signal` is supplied by withResilience, which
 * bounds every call by PAYMENT_GATEWAY_TIMEOUT_MS.
 */
export interface PaymentGateway {
  /**
   * describeToken, called by CHK-EXT-03: checks a client-side SDK token and
   * returns what may be displayed about it (FR-4.6). Reserves no funds.
   */
  describeToken(paymentToken: string, signal?: AbortSignal): Promise<TokenDescription>;
  /** authorize, called by CHK-EXT-05: reserves `amount` against the token (FR-4.7). */
  authorize(request: AuthorizationRequest, signal?: AbortSignal): Promise<AuthorizationResult>;
  /**
   * void (FR-4.8): releases an authorization. Returns false when the gateway
   * does not accept the void.
   */
  voidAuthorization(request: VoidRequest, signal?: AbortSignal): Promise<boolean>;
}

/**
 * §5.6.1: the checkout attempt key is the SHA-256 (hex) of the checkout
 * session identifier concatenated with the client's Idempotency-Key. It is
 * sent as the gateway idempotency key on authorize and on any void of that
 * authorization made by CHK-EXT-05 (§5.6.2), so a retried call cannot take
 * effect twice.
 */
export function checkoutAttemptKey(checkoutSessionId: string, idempotencyKey: string): string {
  return createHash('sha256').update(checkoutSessionId + idempotencyKey).digest('hex');
}

/** What the stub gateway has been asked to do, for tests and local inspection. */
export interface StubPaymentGatewayLog {
  described: string[];
  authorizations: AuthorizationRequest[];
  voids: VoidRequest[];
}

/**
 * The release stub for the Payment Gateway (Checkout ICD §2, §5.6): it
 * simulates tokenizing, authorizing, and voiding, with no network calls and
 * no money moving. The token's text picks the outcome, following
 * test_data/25_test_inputs_payment_gateway_mock.csv (on the test-data branch;
 * not in this tree):
 *
 * | Token contains              | describeToken          | authorize                            |
 * |-----------------------------|------------------------|--------------------------------------|
 * | `invalid`                   | valid = false (422)    | PaymentTokenInvalidError (422)       |
 * | `unavailable`               | unavailable (502)      | unavailable (502)                    |
 * | `decline_insufficient_funds`| valid                  | declined, INSUFFICIENT_FUNDS (402)   |
 * | `decline_expired`           | valid                  | declined, CARD_EXPIRED (402)         |
 * | `decline_do_not_honor`      | valid                  | declined, DO_NOT_HONOR (402)         |
 * | `decline` (other)           | valid                  | declined, OTHER (402)                |
 * | `timeout`                   | valid                  | never answers -> 504 (TC-INT-002)    |
 * | `lost_response`             | valid                  | approved, but the answer is lost -> 504 (TC-CHK-013) |
 * | anything else               | valid                  | approved (TC-INT-001)                |
 *
 * Two more markers combine with any of the above (FQT plan, test-only modes):
 *
 * - `delay_<n>s` (e.g. `tok_visa_delay_8s`): authorize waits n seconds before
 *   answering, like a slow gateway (TC-PERF-004).
 * - `void_fails_once`: the first void of this authorization, by its checkout
 *   attempt key or gateway reference, fails as unavailable (502); later voids
 *   are accepted, as when the gateway comes back (TC-CHK-013, TC-CHK-022).
 *
 * Tokens containing `mastercard` describe as a Mastercard ending 5454,
 * tokens containing `wallet` as a digital wallet with no brand or last4, and
 * all others as a Visa ending 4242; a `last4_NNNN` marker (added by the
 * storefront's stub SDK, services/web/src/payment-sdk.ts) gives the card's own
 * last 4 instead. Every other void is accepted (returns true).
 */
export function createStubPaymentGateway(): PaymentGateway & StubPaymentGatewayLog {
  const described: string[] = [];
  const authorizations: AuthorizationRequest[] = [];
  const voids: VoidRequest[] = [];
  // Authorizations made with `void_fails_once` whose first void hasn't happened yet.
  const failingVoids: { checkoutAttemptKey: string; gatewayReference: string }[] = [];
  return {
    described,
    authorizations,
    voids,
    async describeToken(paymentToken) {
      described.push(paymentToken);
      if (paymentToken.includes('unavailable')) throw new PaymentGatewayUnavailableError();
      if (paymentToken.includes('invalid')) return { valid: false, brand: null, last4: null };
      if (paymentToken.includes('wallet')) return { valid: true, brand: null, last4: null };
      const mastercard = paymentToken.includes('mastercard');
      // The storefront's stub SDK adds the card's last 4 as `last4_NNNN`.
      const last4 = /(?:^|_)last4_(\d{4})(?=_|$)/.exec(paymentToken)?.[1];
      return { valid: true, brand: mastercard ? 'MASTERCARD' : 'VISA', last4: last4 ?? (mastercard ? '5454' : '4242') };
    },
    async authorize(request, signal) {
      authorizations.push(request);
      const { paymentToken } = request;
      const delay = /delay_(\d+)s/.exec(paymentToken);
      if (delay) {
        // Wait, unless the caller's timeout aborts us first.
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, Number(delay[1]) * 1000);
          signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(new PaymentGatewayTimeoutError());
            },
            { once: true },
          );
        });
      }
      if (paymentToken.includes('invalid')) throw new PaymentTokenInvalidError();
      if (paymentToken.includes('unavailable')) throw new PaymentGatewayUnavailableError();
      const decline = (declineCategory: DeclineCategory): AuthorizationResult => ({
        approved: false,
        gatewayReference: null,
        declineCategory,
      });
      if (paymentToken.includes('decline_insufficient_funds')) return decline('INSUFFICIENT_FUNDS');
      if (paymentToken.includes('decline_expired')) return decline('CARD_EXPIRED');
      if (paymentToken.includes('decline_do_not_honor')) return decline('DO_NOT_HONOR');
      if (paymentToken.includes('decline')) return decline('OTHER');
      if (paymentToken.includes('timeout')) {
        // Hang until the caller's timeout aborts us, like an unresponsive gateway.
        await new Promise<never>((_resolve, reject) => {
          if (!signal) return;
          signal.addEventListener('abort', () => reject(new PaymentGatewayTimeoutError()), { once: true });
        });
      }
      const gatewayReference = `gw_stub_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
      if (paymentToken.includes('void_fails_once')) {
        failingVoids.push({ checkoutAttemptKey: request.checkoutAttemptKey, gatewayReference });
      }
      // Approved at the gateway, but the caller never hears back.
      if (paymentToken.includes('lost_response')) throw new PaymentGatewayTimeoutError();
      return { approved: true, gatewayReference, declineCategory: null };
    },
    async voidAuthorization(request) {
      voids.push(request);
      const failing = failingVoids.findIndex(
        (f) =>
          ('checkoutAttemptKey' in request && f.checkoutAttemptKey === request.checkoutAttemptKey) ||
          (request.gatewayReference !== null && f.gatewayReference === request.gatewayReference),
      );
      if (failing !== -1) {
        failingVoids.splice(failing, 1);
        throw new PaymentGatewayUnavailableError();
      }
      return true;
    },
  };
}

/** §5.6.2 circuit-breaker and timeout settings (PAYMENT_GATEWAY_* variables). */
export interface ResilienceOptions {
  /** PAYMENT_GATEWAY_TIMEOUT_MS (default 10,000): bound on every call. */
  timeoutMs: number;
  /** PAYMENT_GATEWAY_CB_FAILURES (default 5): failures within the window that open the circuit. */
  failureThreshold?: number;
  /** PAYMENT_GATEWAY_CB_WINDOW_MS (default 60,000): the window failures are counted in. */
  windowMs?: number;
  /** PAYMENT_GATEWAY_CB_OPEN_MS (default 30,000): how long the circuit stays open before half-opening. */
  openForMs?: number;
  now?: () => number;
}

/**
 * §5.6.2 timeout and circuit breaker, applied to every adapter call
 * (describeToken, authorize, and void; CHK-9). Each call is bounded by
 * PAYMENT_GATEWAY_TIMEOUT_MS (PaymentGatewayTimeoutError, 504). The circuit
 * opens after `failureThreshold` failures or timeouts within `windowMs`;
 * while open, calls fail immediately with PaymentGatewayUnavailableError
 * (502). After `openForMs` it half-opens: one trial call is let through,
 * which closes the circuit if it succeeds and re-opens it if it fails (§8.1;
 * NFR §3.6.1; TC-REL-003). A decline, an invalid token, or an unaccepted void
 * is a healthy gateway answering and is not counted.
 */
export function withResilience(gateway: PaymentGateway, options: ResilienceOptions): PaymentGateway {
  const { timeoutMs, failureThreshold = 5, windowMs = 60_000, openForMs = 30_000, now = Date.now } = options;
  let failures: number[] = [];
  let state: 'closed' | 'open' | 'half-open' = 'closed';
  let openedAt = 0;

  function recordFailure(): void {
    const at = now();
    if (state === 'half-open') {
      state = 'open';
      openedAt = at;
      return;
    }
    failures = failures.filter((t) => t > at - windowMs);
    failures.push(at);
    if (failures.length >= failureThreshold) {
      state = 'open';
      openedAt = at;
      failures = [];
    }
  }

  function recordSuccess(): void {
    if (state === 'half-open') state = 'closed';
  }

  async function call<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (state === 'open') {
      if (now() - openedAt < openForMs) {
        throw new PaymentGatewayUnavailableError('payment gateway circuit breaker is open');
      }
      state = 'half-open';
    } else if (state === 'half-open') {
      // A trial call is already in flight.
      throw new PaymentGatewayUnavailableError('payment gateway circuit breaker is open');
    }

    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new PaymentGatewayTimeoutError());
      }, timeoutMs);
    });
    try {
      const result = await Promise.race([work(controller.signal), timedOut]);
      recordSuccess();
      return result;
    } catch (err) {
      if (err instanceof PaymentGatewayUnavailableError || err instanceof PaymentGatewayTimeoutError) {
        recordFailure();
      } else {
        recordSuccess();
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    describeToken: (token) => call((signal) => gateway.describeToken(token, signal)),
    authorize: (request) => call((signal) => gateway.authorize(request, signal)),
    voidAuthorization: (request) => call((signal) => gateway.voidAuthorization(request, signal)),
  };
}
