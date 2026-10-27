import { describe, expect, it, vi } from 'vitest';

import { configFromEnv, DEFAULT_CONFIG } from '../src/config.ts';
import { httpAddressBook } from '../src/integrations/address-book.ts';
import { validateAddress } from '../src/integrations/address-validation.ts';
import {
  PaymentDeclinedError,
  PaymentGatewayTimeoutError,
  PaymentGatewayUnavailableError,
  withResilience,
} from '../src/integrations/payment-gateway.ts';
import type { PaymentGateway } from '../src/integrations/payment-gateway.ts';
import { applyRate, computeTotals, fromCents, toCents } from '../src/money.ts';
import { ADDRESS } from './helpers.ts';

// Unit tests for money arithmetic, configuration, payment-gateway resilience,
// and the AUTH-INT-01 client. Traces to STP v1.1 (docs/stp.md) §13.4
// TC-CHK-011, TC-CHK-014, §13.5 TC-INT-008, and §13.9 TC-REL-003 (all
// partial); the remaining blocks are not STP test cases.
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
      }),
    ).toMatchObject({ sessionTtlSeconds: 600, paymentMethodsEnabled: ['CARD'], taxRate: '0.0625', shippingFee: '0.00', currency: 'CAD' });
  });

  it.each([
    ['CHECKOUT_SESSION_TTL_SECONDS', 'abc'],
    ['PAYMENT_METHODS_ENABLED', 'CARD,BITCOIN'],
    ['TAX_RATE', '8%'],
    ['SHIPPING_FEE', '5'],
  ])('refuses a bad %s', (name, value) => {
    expect(() => configFromEnv({ [name]: value })).toThrow(name);
  });
});

describe('payment gateway timeout and circuit breaker (ICD §5.6.2)', () => {
  function gatewayThat(authorize: PaymentGateway['authorize']): PaymentGateway {
    return { describeToken: vi.fn(), authorize, voidAuthorization: vi.fn() };
  }
  const request = { paymentToken: 't', amount: '1.00', currency: 'USD', reference: 'r' };
  const signal = () => new AbortController().signal;

  // STP TC-CHK-011 (FR-4.7): Verify ... a timeout returns 504. (partial:
  // unit-level; a slow gateway raises PaymentGatewayTimeoutError)
  it('times out a slow gateway with PaymentGatewayTimeoutError (504)', async () => {
    const slow = gatewayThat(() => new Promise(() => {}));

    await expect(withResilience(slow, { timeoutMs: 20 }).authorize(request, signal())).rejects.toBeInstanceOf(
      PaymentGatewayTimeoutError,
    );
  });

  // STP TC-REL-003 (SRS §3.6.1): Verify the payment-gateway circuit breaker
  // opens after 5 consecutive failures within 60 seconds, fails fast with 502
  // while open, and half-opens after 30 seconds. (partial: opens after a
  // configurable threshold, fails fast, and lets calls through after the open
  // period; uses test thresholds, not 5 / 60 s / 30 s)
  it('opens the circuit after repeated outages, then fails fast (502)', async () => {
    let clock = 0;
    const authorize = vi.fn().mockRejectedValue(new PaymentGatewayUnavailableError());
    const gateway = withResilience(gatewayThat(authorize), { timeoutMs: 50, failureThreshold: 2, openForMs: 1000, now: () => clock });

    await expect(gateway.authorize(request, signal())).rejects.toThrow();
    await expect(gateway.authorize(request, signal())).rejects.toThrow();
    await expect(gateway.authorize(request, signal())).rejects.toThrow('circuit breaker is open');
    expect(authorize).toHaveBeenCalledTimes(2);

    clock = 1001; // the circuit closes again
    await expect(gateway.authorize(request, signal())).rejects.toBeInstanceOf(PaymentGatewayUnavailableError);
    expect(authorize).toHaveBeenCalledTimes(3);
  });

  // STP TC-REL-003 (SRS §3.6.1): Verify the payment-gateway circuit breaker
  // opens after ... consecutive failures. (partial: a decline does not count
  // as a failure)
  it('does not count a decline as an outage', async () => {
    const authorize = vi.fn().mockRejectedValue(new PaymentDeclinedError('OTHER'));
    const gateway = withResilience(gatewayThat(authorize), { timeoutMs: 50, failureThreshold: 1 });

    await expect(gateway.authorize(request, signal())).rejects.toBeInstanceOf(PaymentDeclinedError);
    await expect(gateway.authorize(request, signal())).rejects.toBeInstanceOf(PaymentDeclinedError);
    expect(authorize).toHaveBeenCalledTimes(2);
  });
});

// ICD v1.0 address-validation fallback (withdrawn in v1.2). Not an STP v1.1
// test case.
describe('validateAddress (ICD v1.0 only; address validation withdrawn in v1.2 §5.7)', () => {
  it('falls back to UNVERIFIED when the validator throws', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const address = { ...ADDRESS };

    const result = await validateAddress({ validate: () => Promise.reject(new Error('down')) }, address, 100);

    expect(result).toEqual({ result: 'UNVERIFIED', address });
  });
});

describe('httpAddressBook (AUTH-INT-01)', () => {
  const ID = '3f1c2a9e-8d4b-4c1a-9e2f-5b7d6a1c0e44';

  function respond(status: number, body: unknown = {}) {
    return vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(body), { status }));
  }

  // STP TC-INT-008 (SRS §3.1.4, §3.6.3): Verify ... that AUTH-INT-01 and
  // CART-INT-01 also require the customer's forwarded credential. (partial:
  // the AUTH-INT-01 client forwards the customer's token)
  it("returns the address, forwarding the customer's token", async () => {
    const fetchFn = respond(200, { id: ID, ...ADDRESS, line2: null });

    const address = await httpAddressBook('http://auth', fetchFn).getSavedAddress(ID, 'user-token');

    expect(address).toEqual({ ...ADDRESS, line2: null });
    expect(fetchFn).toHaveBeenCalledWith(
      `http://auth/internal/addresses/${ID}`,
      expect.objectContaining({ headers: { Authorization: 'Bearer user-token' } }),
    );
  });

  // AUTH-INT-01 error statuses are mapped to Checkout errors. Not an STP v1.1
  // test case (TC-INT-009 expects 502 DEPENDENCY_UNAVAILABLE, not 503).
  it.each([
    [401, 401, 'UNAUTHORIZED'],
    [403, 403, 'FORBIDDEN'],
    [404, 404, 'RESOURCE_NOT_FOUND'],
    [500, 503, 'SERVICE_UNAVAILABLE'],
  ])('maps HTTP %i to %i %s', async (upstream, status, code) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(httpAddressBook('http://auth', respond(upstream)).getSavedAddress(ID, 't')).rejects.toMatchObject({
      status,
      code,
    });
  });

  // An unreachable Auth Service yields 503. Not an STP v1.1 test case
  // (TC-INT-009 expects 502 DEPENDENCY_UNAVAILABLE).
  it('returns 503 when the Auth Service is unreachable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));

    await expect(httpAddressBook('http://auth', fetchFn).getSavedAddress(ID, 't')).rejects.toMatchObject({ status: 503 });
  });
});
