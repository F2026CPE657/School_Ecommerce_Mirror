import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { httpCartReader } from '../src/carts.ts';
import { configFromEnv, DEFAULT_CONFIG } from '../src/config.ts';
import { httpAddressBook } from '../src/integrations/address-book.ts';
import { createStubNotifier } from '../src/integrations/notifier.ts';
import type { NotificationMessage } from '../src/integrations/notifier.ts';
import {
  PaymentGatewayTimeoutError,
  PaymentGatewayUnavailableError,
  PaymentTokenInvalidError,
  checkoutAttemptKey,
  createStubPaymentGateway,
  withResilience,
} from '../src/integrations/payment-gateway.ts';
import type { AuthorizationResult, PaymentGateway } from '../src/integrations/payment-gateway.ts';
import { applyRate, computeTotals, fromCents, toCents } from '../src/money.ts';
import { ADDRESS } from './helpers.ts';

// Unit tests for money arithmetic, configuration, the Payment Integration
// Adapter (stub, timeout, circuit breaker), the notifier stub, and the
// AUTH-INT-01 and CART-INT-01 clients. Traces to STP v1.1 (docs/stp.md) §13.4
// TC-CHK-011, TC-CHK-014, §13.5 TC-INT-003, TC-INT-004, TC-INT-008, and §13.9
// TC-REL-003; the remaining blocks are not STP test cases.
// "ICD" in comments and test titles means the Checkout/Order Service ICD
// v1.2 (docs/icd/checkout-order-service.md) unless another version is named.

// STP TC-CHK-014 (FR-4.9): Verify ... that the arithmetic follows Checkout ICD
// Table 6-7. (partial: unit-level cents conversion, half-up tax rounding, and
// total = subtotal + tax + shipping)
describe('money (ICD Table 6-7)', () => {
  it('converts between strings and cents', () => {
    expect(toCents('15.78')).toBe(1578);
    expect(fromCents(5)).toBe('0.05');
    expect(() => toCents('15.7')).toThrow();
  });

  it('rounds tax half-up', () => {
    expect(applyRate(1250, '0.1')).toBe(125);
    expect(applyRate(5, '0.1')).toBe(1); // 0.5 cents -> 1
    expect(applyRate(4, '0.1')).toBe(0); // 0.4 cents -> 0
  });

  it('totals = subtotal + tax + shipping', () => {
    expect(computeTotals([{ quantity: 3, unitPrice: '0.10' }, { quantity: 1, unitPrice: '0.20' }], DEFAULT_CONFIG)).toEqual({
      subtotal: '0.50',
      tax: '0.04',
      shippingFee: '5.00',
      total: '5.54',
      currency: 'USD',
    });
  });
});

// Configuration is parsed from environment variables with defaults and
// validation. Not an STP v1.1 test case.
describe('configFromEnv', () => {
  it('uses the defaults when nothing is set', () => {
    expect(configFromEnv({})).toEqual(DEFAULT_CONFIG);
  });

  it('reads every variable', () => {
    expect(
      configFromEnv({
        CHECKOUT_SESSION_TTL_SECONDS: '600',
        PAYMENT_METHODS_ENABLED: 'card',
        TAX_RATE: '0.0625',
        SHIPPING_FEE: '0.00',
        STORE_CURRENCY: 'CAD',
        PAYMENT_GATEWAY_TIMEOUT_MS: '5000',
        PAYMENT_GATEWAY_CB_FAILURES: '3',
        PAYMENT_GATEWAY_CB_WINDOW_MS: '10000',
        PAYMENT_GATEWAY_CB_OPEN_MS: '2000',
      }),
    ).toEqual({
      sessionTtlSeconds: 600,
      paymentMethodsEnabled: ['CARD'],
      taxRate: '0.0625',
      shippingFee: '0.00',
      currency: 'CAD',
      paymentGatewayTimeoutMs: 5000,
      paymentGatewayCbFailures: 3,
      paymentGatewayCbWindowMs: 10000,
      paymentGatewayCbOpenMs: 2000,
    });
  });

  // ICD §5.6.2 breaker defaults. Not an STP v1.1 test case.
  it('defaults the circuit breaker to 5 failures in 60 s, open for 30 s (ICD §5.6.2)', () => {
    expect(configFromEnv({})).toMatchObject({
      paymentGatewayTimeoutMs: 10_000,
      paymentGatewayCbFailures: 5,
      paymentGatewayCbWindowMs: 60_000,
      paymentGatewayCbOpenMs: 30_000,
    });
  });

  it.each([
    ['PAYMENT_GATEWAY_CB_FAILURES', '0'],
    ['PAYMENT_GATEWAY_CB_WINDOW_MS', 'soon'],
    ['CHECKOUT_SESSION_TTL_SECONDS', 'abc'],
    ['PAYMENT_METHODS_ENABLED', 'CARD,BITCOIN'],
    ['TAX_RATE', '8%'],
    ['SHIPPING_FEE', '5'],
  ])('refuses a bad %s', (name, value) => {
    expect(() => configFromEnv({ [name]: value })).toThrow(name);
  });
});

describe('Payment Integration Adapter stub (ICD §5.6.1)', () => {
  // The adapter's result shapes (§5.6.1): describeToken -> {valid, brand,
  // last4} (no expiry), authorize -> {approved, gatewayReference,
  // declineCategory} (a decline is a result, not an error), void -> boolean.
  // Not an STP v1.1 test case.
  it('returns the §5.6.1 shapes', async () => {
    const gateway = createStubPaymentGateway();
    const request = { checkoutAttemptKey: 'k', amount: '1.00', currency: 'USD' };

    expect(await gateway.describeToken('tok_visa')).toEqual({ valid: true, brand: 'VISA', last4: '4242' });
    expect(await gateway.describeToken('tok_mastercard')).toEqual({ valid: true, brand: 'MASTERCARD', last4: '5454' });
    expect(await gateway.describeToken('tok_invalid')).toEqual({ valid: false, brand: null, last4: null });
    // The storefront SDK's last4 marker gives the card's own last 4.
    expect(await gateway.describeToken('tok_decline_insufficient_funds_last4_9995_ab12cd34')).toEqual({ valid: true, brand: 'VISA', last4: '9995' });
    expect(await gateway.describeToken('tok_mastercard_last4_5100_x1')).toEqual({ valid: true, brand: 'MASTERCARD', last4: '5100' });
    expect(await gateway.authorize({ ...request, paymentToken: 'tok_visa' })).toEqual({
      approved: true,
      gatewayReference: expect.stringMatching(/^gw_stub_/),
      declineCategory: null,
    });
    expect(await gateway.authorize({ ...request, paymentToken: 'tok_decline_expired' })).toEqual({
      approved: false,
      gatewayReference: null,
      declineCategory: 'CARD_EXPIRED',
    });
    await expect(gateway.authorize({ ...request, paymentToken: 'tok_invalid' })).rejects.toBeInstanceOf(PaymentTokenInvalidError);
    expect(await gateway.voidAuthorization({ checkoutAttemptKey: 'k', gatewayReference: null })).toBe(true);
  });

  // STP TC-CHK-013 (FR-4.8): Verify that an authorization approved by the
  // gateway whose response is lost is voided. (partial: the stub's
  // lost_response mode approves, then fails as a timeout)
  it('lost_response: approves, then fails as a timeout', async () => {
    const gateway = createStubPaymentGateway();

    await expect(
      gateway.authorize({ checkoutAttemptKey: 'k', amount: '1.00', currency: 'USD', paymentToken: 'tok_lost_response' }),
    ).rejects.toBeInstanceOf(PaymentGatewayTimeoutError);
    expect(gateway.authorizations).toHaveLength(1);
  });

  // STP TC-CHK-013, TC-CHK-022 (FR-4.8): Verify a failed void is reported.
  // (partial: the stub's void_fails_once mode, by attempt key and by gateway
  // reference)
  it('void_fails_once: the first void fails as unavailable, later ones succeed', async () => {
    const gateway = createStubPaymentGateway();
    const { gatewayReference } = await gateway.authorize({
      checkoutAttemptKey: 'k1',
      amount: '1.00',
      currency: 'USD',
      paymentToken: 'tok_visa_void_fails_once',
    });
    await gateway.authorize({ checkoutAttemptKey: 'k2', amount: '1.00', currency: 'USD', paymentToken: 'tok_void_fails_once' });

    await expect(gateway.voidAuthorization({ orderId: 'o1', gatewayReference })).rejects.toBeInstanceOf(
      PaymentGatewayUnavailableError,
    );
    expect(await gateway.voidAuthorization({ orderId: 'o1', gatewayReference })).toBe(true);
    await expect(gateway.voidAuthorization({ checkoutAttemptKey: 'k2', gatewayReference: null })).rejects.toBeInstanceOf(
      PaymentGatewayUnavailableError,
    );
    expect(await gateway.voidAuthorization({ checkoutAttemptKey: 'k2', gatewayReference: null })).toBe(true);
  });

  // STP TC-PERF-004: Verify a slow gateway response doesn't hold up other
  // checkouts. (partial: the stub's delay_<n>s mode waits, then answers, and
  // gives up when the caller aborts)
  it('delay_<n>s: answers after the delay, or times out when aborted', async () => {
    vi.useFakeTimers();
    try {
      const gateway = createStubPaymentGateway();
      const request = { checkoutAttemptKey: 'k', amount: '1.00', currency: 'USD', paymentToken: 'tok_visa_delay_8s' };

      const slow = gateway.authorize(request);
      await vi.advanceTimersByTimeAsync(7_999);
      let settled = false;
      void slow.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await slow).toMatchObject({ approved: true });

      const controller = new AbortController();
      const aborted = gateway.authorize(request, controller.signal);
      controller.abort();
      await expect(aborted).rejects.toBeInstanceOf(PaymentGatewayTimeoutError);
    } finally {
      vi.useRealTimers();
    }
  });

  // §5.6.1: the checkout attempt key is SHA-256(sessionId + Idempotency-Key).
  // Not an STP v1.1 test case.
  it('derives the checkout attempt key from the session id and the Idempotency-Key', () => {
    const expected = createHash('sha256').update('session-1' + 'key-1').digest('hex');

    expect(checkoutAttemptKey('session-1', 'key-1')).toBe(expected);
    expect(checkoutAttemptKey('session-1', 'key-2')).not.toBe(expected);
  });
});

describe('payment gateway timeout and circuit breaker (ICD §5.6.2)', () => {
  const APPROVED: AuthorizationResult = { approved: true, gatewayReference: 'gw', declineCategory: null };

  function gatewayThat(authorize: PaymentGateway['authorize'], voidAuthorization: PaymentGateway['voidAuthorization'] = vi.fn()): PaymentGateway {
    return { describeToken: vi.fn(), authorize, voidAuthorization };
  }
  const request = { checkoutAttemptKey: 'k', paymentToken: 't', amount: '1.00', currency: 'USD' };

  // STP TC-CHK-011 (FR-4.7): Verify ... a timeout returns 504. (partial:
  // unit-level; a slow gateway raises PaymentGatewayTimeoutError)
  it('times out a slow gateway with PaymentGatewayTimeoutError (504)', async () => {
    const slow = gatewayThat(() => new Promise(() => {}));

    await expect(withResilience(slow, { timeoutMs: 20 }).authorize(request)).rejects.toBeInstanceOf(PaymentGatewayTimeoutError);
  });

  // The void is bounded by the same timeout and breaker (ICD §5.6.2). Not an
  // STP v1.1 test case.
  it('bounds a void by the timeout too', async () => {
    const gateway = gatewayThat(vi.fn(), () => new Promise(() => {}));

    await expect(
      withResilience(gateway, { timeoutMs: 20 }).voidAuthorization({ checkoutAttemptKey: 'k', gatewayReference: null }),
    ).rejects.toBeInstanceOf(PaymentGatewayTimeoutError);
  });

  // STP TC-REL-003 (SRS §3.6.1): Verify the payment-gateway circuit breaker
  // opens after 5 consecutive failures within 60 seconds, fails fast with 502
  // while open, and half-opens after 30 seconds.
  it('opens after 5 failures within 60 s, fails fast while open, and half-opens after 30 s (TC-REL-003)', async () => {
    let clock = 0;
    const authorize = vi.fn<PaymentGateway['authorize']>().mockRejectedValue(new PaymentGatewayUnavailableError());
    const gateway = withResilience(gatewayThat(authorize), { timeoutMs: 50, now: () => clock });

    for (let i = 0; i < 5; i += 1) {
      clock += 10_000; // 5 failures 10 s apart: all within 60 s
      await expect(gateway.authorize(request)).rejects.toBeInstanceOf(PaymentGatewayUnavailableError);
    }
    expect(authorize).toHaveBeenCalledTimes(5);

    // Open: fails fast without calling the gateway.
    clock += 29_999;
    await expect(gateway.authorize(request)).rejects.toThrow('circuit breaker is open');
    expect(authorize).toHaveBeenCalledTimes(5);

    // Half-open after 30 s: one trial goes through; it fails, so it re-opens.
    clock += 1;
    await expect(gateway.authorize(request)).rejects.not.toThrow('circuit breaker is open');
    expect(authorize).toHaveBeenCalledTimes(6);
    await expect(gateway.authorize(request)).rejects.toThrow('circuit breaker is open');

    // The next trial, 30 s later, succeeds and closes the circuit.
    authorize.mockResolvedValue(APPROVED);
    clock += 30_000;
    await expect(gateway.authorize(request)).resolves.toEqual(APPROVED);
    await expect(gateway.authorize(request)).resolves.toEqual(APPROVED);
    expect(authorize).toHaveBeenCalledTimes(8);
  });

  // STP TC-REL-003 (SRS §3.6.1): Verify the payment-gateway circuit breaker
  // opens after 5 consecutive failures within 60 seconds. (partial: failures
  // spread over more than 60 s, and declines, do not open it)
  it('does not open for failures spread beyond the 60 s window, or for declines (TC-REL-003)', async () => {
    let clock = 0;
    const authorize = vi.fn<PaymentGateway['authorize']>().mockRejectedValue(new PaymentGatewayTimeoutError());
    const gateway = withResilience(gatewayThat(authorize), { timeoutMs: 50, now: () => clock });

    for (let i = 0; i < 8; i += 1) {
      clock += 15_001; // never 5 within 60 s
      await expect(gateway.authorize(request)).rejects.toBeInstanceOf(PaymentGatewayTimeoutError);
    }
    authorize.mockResolvedValue({ approved: false, gatewayReference: null, declineCategory: 'OTHER' });
    for (let i = 0; i < 6; i += 1) await gateway.authorize(request);

    expect(authorize).toHaveBeenCalledTimes(14);
  });

  // The thresholds come from PAYMENT_GATEWAY_CB_* (ICD §5.6.2). Not an STP
  // v1.1 test case.
  it('uses the configured thresholds', async () => {
    let clock = 0;
    const authorize = vi.fn<PaymentGateway['authorize']>().mockRejectedValue(new PaymentGatewayUnavailableError());
    const gateway = withResilience(gatewayThat(authorize), {
      timeoutMs: 50,
      failureThreshold: 2,
      windowMs: 1000,
      openForMs: 500,
      now: () => clock,
    });

    await expect(gateway.authorize(request)).rejects.toThrow();
    await expect(gateway.authorize(request)).rejects.toThrow();
    await expect(gateway.authorize(request)).rejects.toThrow('circuit breaker is open');
    clock = 500;
    await expect(gateway.authorize(request)).rejects.not.toThrow('circuit breaker is open');
    expect(authorize).toHaveBeenCalledTimes(3);
  });
});

describe('notifier stub (ICD §5.8)', () => {
  const message: NotificationMessage = {
    to: 'guest@example.com',
    template: 'ORDER_CONFIRMATION',
    data: { orderId: 'o-1', status: 'PLACED', previousStatus: null, items: [], total: '1.00', currency: 'USD' },
  };

  // STP TC-INT-003 (SRS §3.1.3 Email Delivery): Verify ... order-notification
  // emails are dispatched through the email adapter and recorded by the email
  // stub with the correct template and recipient. (partial: the stub records
  // each payload as sent)
  it('records every payload and delivers it after the current call (TC-INT-003)', async () => {
    const deliver = vi.fn();
    const notifier = createStubNotifier({ deliver });

    notifier.send(message);

    expect(notifier.sent).toEqual([message]);
    expect(deliver).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledWith(message));
  });

  // STP TC-INT-004 (SRS §3.1.3, §2.5): Verify an unavailable email service
  // never blocks or fails the originating request and that dispatch is
  // retried. (partial: send() never throws for a delivery failure, and
  // delivery is retried; the request side is in confirm.test.ts)
  it('retries a failed delivery without failing send() (TC-INT-004)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deliver = vi.fn().mockRejectedValueOnce(new Error('SMTP 503')).mockRejectedValueOnce(new Error('SMTP 503'));
    const notifier = createStubNotifier({ deliver, attempts: 3, retryDelayMs: 1 });

    expect(() => notifier.send(message)).not.toThrow();

    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(3));
  });
});

describe('httpAddressBook (AUTH-INT-01)', () => {
  const ID = '3f1c2a9e-8d4b-4c1a-9e2f-5b7d6a1c0e44';

  function respond(status: number, body: unknown = {}) {
    return vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(body), { status }));
  }

  // STP TC-INT-008 (SRS §3.1.4, §3.6.3): Verify internal endpoints ... reject
  // a missing or wrong X-Internal-Key header ..., and that AUTH-INT-01 and
  // CART-INT-01 also require the customer's forwarded credential. (partial:
  // the AUTH-INT-01 client sends X-Internal-Key and forwards the customer's
  // token)
  it("returns the address, sending X-Internal-Key and forwarding the customer's token", async () => {
    const fetchFn = respond(200, { id: ID, ...ADDRESS, line2: null });

    const address = await httpAddressBook('http://auth', 'the-key', fetchFn).getSavedAddress(ID, 'user-token');

    expect(address).toEqual({ ...ADDRESS, line2: null });
    expect(fetchFn).toHaveBeenCalledWith(
      `http://auth/internal/auth/addresses/${ID}`,
      expect.objectContaining({ headers: { 'X-Internal-Key': 'the-key', Authorization: 'Bearer user-token' } }),
    );
  });

  // AUTH-INT-01 (ICD §5.4): 403 passes through unchanged; any other non-OK
  // status is 502 DEPENDENCY_UNAVAILABLE. Not an STP v1.1 test case.
  it.each([
    [403, 403, 'FORBIDDEN'],
    [401, 502, 'DEPENDENCY_UNAVAILABLE'],
    [404, 502, 'DEPENDENCY_UNAVAILABLE'],
    [500, 502, 'DEPENDENCY_UNAVAILABLE'],
  ])('maps HTTP %i to %i %s', async (upstream, status, code) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(httpAddressBook('http://auth', 'k', respond(upstream)).getSavedAddress(ID, 't')).rejects.toMatchObject({
      status,
      code,
    });
  });

  // An unreachable Auth Service, or an unexpected body, is 502
  // DEPENDENCY_UNAVAILABLE (ICD §5.4, §8.1). Not an STP v1.1 test case.
  it('returns 502 DEPENDENCY_UNAVAILABLE when the Auth Service is unreachable or answers oddly', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const unreachable = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));

    await expect(httpAddressBook('http://auth', 'k', unreachable).getSavedAddress(ID, 't')).rejects.toMatchObject({
      status: 502,
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    await expect(httpAddressBook('http://auth', 'k', respond(200, { id: ID })).getSavedAddress(ID, 't')).rejects.toMatchObject({
      status: 502,
      code: 'DEPENDENCY_UNAVAILABLE',
    });
  });
});

describe('httpCartReader (CART-INT-01)', () => {
  const CART = '0b8f6c1e-2a4d-4e5f-8a9b-1c2d3e4f5a6b';
  const PRODUCT = '6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const ITEM = { id: 'i1', productId: PRODUCT, name: 'Organic Bananas (1 lb)', quantity: 2, unitPriceSnapshot: '4.99', lineTotal: '9.98' };
  const guestIdentity = { kind: 'guest', sessionToken: 'guest-token', sessionTokenHash: 'h' } as const;
  const userIdentity = { kind: 'user', userId: 'u', email: 'u@example.com', accessToken: 'user-token' } as const;

  function respond(status: number, body: unknown = {}) {
    return vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(body), { status }));
  }
  const errorBody = (code: string, details: object = {}) => ({ error: { code, message: code, details } });

  // STP TC-INT-008 (SRS §3.1.4, §3.6.3): Verify ... that AUTH-INT-01 and
  // CART-INT-01 also require the customer's forwarded credential. (partial:
  // the CART-INT-01 client sends X-Internal-Key and forwards the guest token,
  // the bearer token, or both)
  it('reads the acting cart, sending X-Internal-Key and forwarding the credentials (ICD §5.3)', async () => {
    const fetchFn = respond(200, { cartId: CART, status: 'ACTIVE', items: [ITEM], subtotal: '9.98', merge: { merged: true, adjustedProductIds: [] } });
    const reader = httpCartReader('http://cart', 'the-key', fetchFn);

    const cart = await reader.readActingCart(guestIdentity);
    await reader.readActingCart(userIdentity);
    await reader.readActingCart({ ...userIdentity, cartSessionToken: 'guest-token' });

    expect(cart).toEqual({
      cartId: CART,
      lines: [{ productId: PRODUCT, name: 'Organic Bananas (1 lb)', quantity: 2, unitPrice: '4.99' }],
    });
    expect(fetchFn.mock.calls.map(([url, init]) => [url, init?.headers])).toEqual([
      ['http://cart/internal/carts/current', { 'X-Internal-Key': 'the-key', 'X-Cart-Session-Token': 'guest-token' }],
      ['http://cart/internal/carts/current', { 'X-Internal-Key': 'the-key', Authorization: 'Bearer user-token' }],
      [
        'http://cart/internal/carts/current',
        { 'X-Internal-Key': 'the-key', Authorization: 'Bearer user-token', 'X-Cart-Session-Token': 'guest-token' },
      ],
    ]);
  });

  // ICD §5.3 Failure Handling. Not an STP v1.1 test case.
  it.each([
    ['404 CART_NOT_FOUND for a guest', 404, errorBody('CART_NOT_FOUND'), guestIdentity, 401, 'UNAUTHORIZED'],
    ['404 CART_NOT_FOUND for a user', 404, errorBody('CART_NOT_FOUND'), userIdentity, 409, 'CART_EMPTY'],
    ['200 with no items', 200, { cartId: CART, status: 'ACTIVE', items: [], subtotal: '0.00' }, userIdentity, 409, 'CART_EMPTY'],
    ['401', 401, errorBody('UNAUTHORIZED'), userIdentity, 401, 'UNAUTHORIZED'],
    ['404 without CART_NOT_FOUND', 404, errorBody('RESOURCE_NOT_FOUND'), userIdentity, 502, 'DEPENDENCY_UNAVAILABLE'],
    ['409 of another kind', 409, errorBody('CONFLICT'), userIdentity, 502, 'DEPENDENCY_UNAVAILABLE'],
    ['502 from Product Search', 502, errorBody('DEPENDENCY_UNAVAILABLE'), userIdentity, 502, 'DEPENDENCY_UNAVAILABLE'],
    ['503', 503, errorBody('SERVICE_UNAVAILABLE'), userIdentity, 502, 'DEPENDENCY_UNAVAILABLE'],
    ['a malformed 200 body', 200, { cartId: CART, items: [{ productId: PRODUCT }] }, userIdentity, 502, 'DEPENDENCY_UNAVAILABLE'],
  ] as const)('maps %s to %i %s', async (_what, upstream, body, identity, status, code) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(httpCartReader('http://cart', 'k', respond(upstream, body)).readActingCart(identity)).rejects.toMatchObject({
      status,
      code,
    });
  });

  // FR-3.9, ICD §5.3: 409 INSUFFICIENT_INVENTORY passes through with the same
  // details.productIds (TC-CART-015). Not itself an STP v1.1 test case.
  it('passes 409 INSUFFICIENT_INVENTORY through with its productIds', async () => {
    const fetchFn = respond(409, errorBody('INSUFFICIENT_INVENTORY', { productIds: [PRODUCT] }));

    await expect(httpCartReader('http://cart', 'k', fetchFn).readActingCart(userIdentity)).rejects.toMatchObject({
      status: 409,
      code: 'INSUFFICIENT_INVENTORY',
      details: { productIds: [PRODUCT] },
    });
  });

  // An unreachable Cart Service is 502 DEPENDENCY_UNAVAILABLE (ICD §5.3,
  // TC-INT-009). Not itself an STP v1.1 test case.
  it('returns 502 DEPENDENCY_UNAVAILABLE when the Cart Service is unreachable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const unreachable = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));

    await expect(httpCartReader('http://cart', 'k', unreachable).readActingCart(guestIdentity)).rejects.toMatchObject({
      status: 502,
      code: 'DEPENDENCY_UNAVAILABLE',
    });
  });
});
