import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@ecommerce/shared';

import { DEFAULT_CONFIG } from '../src/config.ts';
import {
  ADDRESS,
  JWT_SECRET,
  buildApp,
  createTestDb,
  get,
  guest,
  post,
  seedGuestCart,
  seedProduct,
  seedUserCart,
  user,
  walkToReview,
} from './helpers.ts';
import type { TestDb } from './helpers.ts';

// Checkout wizard steps 1-3 (address, payment methods, payment selection,
// summary). Traces to STP v1.1 (docs/stp.md) §13.4 TC-CHK-002..009, TC-CHK-014,
// plus §13.3 TC-CART-013, §13.5 TC-INT-005, and §13.8 TC-SEC-004, TC-SEC-007
// (mostly partial; see each test).
// "ICD" in comments and test titles means the Checkout/Order Service ICD
// v1.2 (docs/icd/checkout-order-service.md) unless another version is named.

let db: TestDb;
let productId: string;

// Starting PGlite can be slow when every workspace's tests run at once.
beforeAll(async () => {
  db = await createTestDb();
  productId = await seedProduct(db, { inventory: 1000 });
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
});

async function guestWithCart() {
  const { token } = await seedGuestCart(db, [{ productId, quantity: 2 }]);
  return guest(token);
}

describe('POST /checkout/address (CHK-EXT-01)', () => {
  // STP TC-CHK-004 (FR-4.2): Verify a new shipping address (and, for a guest, a
  // contact email) is collected and echoed in the checkout session.
  // (partial: guest address and contact email; CART_EMPTY is tested below)
  //
  // STP TC-CART-013 (FR-3.7): Verify a guest can complete a purchase end to end
  // without an account. (partial: a guest can start checkout at the address
  // step)
  it('accepts a complete guest address and starts the session (FR-3.7, FR-4.2; TC-CHK-004, TC-CART-013)', async () => {
    const { app } = buildApp(db);
    const headers = await guestWithCart();

    const res = await post(app, '/checkout/address', headers, { address: ADDRESS, contactEmail: 'guest@example.com' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      step: 'ADDRESS_COMPLETE',
      nextStep: 'PAYMENT',
      shippingAddress: ADDRESS,
      addressValidation: 'VERIFIED',
      contactEmail: 'guest@example.com',
    });
    expect(res.body.checkoutId).toMatch(/^[0-9a-f-]{36}$/);
    // Expires CHECKOUT_SESSION_TTL_SECONDS from now.
    const ttl = (Date.parse(res.body.expiresAt) - Date.now()) / 1000;
    expect(ttl).toBeGreaterThan(DEFAULT_CONFIG.sessionTtlSeconds - 60);
    expect(ttl).toBeLessThanOrEqual(DEFAULT_CONFIG.sessionTtlSeconds + 1);
  });

  // The next four tests check ICD v1.0 external address validation, which
  // conflicts with TC-CHK-005 ("no external address-validation call is made").
  // Not STP v1.1 test cases.
  it('returns the normalized address when the validator corrects it (ICD v1.0 only; address validation withdrawn in v1.2 §5.7)', async () => {
    const { app } = buildApp(db);
    const headers = await guestWithCart();

    const res = await post(app, '/checkout/address', headers, {
      address: { line1: '10 Downing Street', city: 'London', region: 'Westminster', postalCode: 'sw1a 2aa', country: 'GB' },
      contactEmail: 'guest@example.com',
    });

    expect(res.status).toBe(200);
    expect(res.body.addressValidation).toBe('NORMALIZED');
    expect(res.body.shippingAddress).toMatchObject({ region: 'WESTMINSTER', postalCode: 'SW1A 2AA', line2: null });
  });

  it('continues UNVERIFIED when the address-validation service is down (ICD v1.0 only; address validation withdrawn in v1.2 §5.7)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { app } = buildApp(db);
    const headers = await guestWithCart();

    const res = await post(app, '/checkout/address', headers, {
      address: { line1: '1 Unreachable Lane', city: 'Nowhere', region: 'ZZ', postalCode: '00000', country: 'US' },
      contactEmail: 'guest@example.com',
    });

    expect(res.status).toBe(200);
    expect(res.body.addressValidation).toBe('UNVERIFIED');
  });

  it('continues UNVERIFIED when the validator is too slow (ICD v1.0 only; address validation withdrawn in v1.2 §5.7)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { app } = buildApp(db, {
      addressValidator: { validate: (_a, signal) => new Promise((_r, reject) => signal.addEventListener('abort', () => reject(signal.reason))) },
    });

    const res = await post(app, '/checkout/address', await guestWithCart(), { address: ADDRESS, contactEmail: 'g@example.com' });

    expect(res.status).toBe(200);
    expect(res.body.addressValidation).toBe('UNVERIFIED');
  });

  it('returns 422 ADDRESS_UNDELIVERABLE when the validator rejects the address (ICD v1.0 only; address validation withdrawn in v1.2 §5.7)', async () => {
    const { app } = buildApp(db);

    const res = await post(app, '/checkout/address', await guestWithCart(), {
      address: { ...ADDRESS, line1: '1 Undeliverable Road' },
      contactEmail: 'guest@example.com',
    });

    expect(res.status).toBe(422);
    expect(res.body.error).toEqual({ code: 'ADDRESS_UNDELIVERABLE', message: "We can't deliver to this address.", details: {} });
  });

  // STP TC-CHK-005 (FR-4.3): Verify each missing required field and each
  // malformed field (postal code, ISO 3166-1 country code, field lengths)
  // returns 400 VALIDATION_ERROR, and that no external address-validation call
  // is made. (partial: the missing/malformed-field 400s; the absence of an
  // external validation call is not asserted)
  // Rows from test_data/23_test_inputs_checkout_address.csv (on the test-data
  // branch; not in this tree).
  it.each([
    ['line1 missing', { ...ADDRESS, line1: '' }, 'address.line1'],
    ['city missing', { ...ADDRESS, city: undefined }, 'address.city'],
    ['malformed US postal code', { ...ADDRESS, postalCode: 'ABCDE' }, 'address.postalCode'],
    ['country missing', { ...ADDRESS, country: '' }, 'address.country'],
    ['country not ISO alpha-2', { ...ADDRESS, country: 'USA' }, 'address.country'],
    ['line1 too long', { ...ADDRESS, line1: 'x'.repeat(201) }, 'address.line1'],
    ['an unknown field', { ...ADDRESS, county: 'Sangamon' }, 'address.county'],
  ])('rejects an address with %s with 400 (FR-4.3; TC-CHK-005)', async (_what, address, field) => {
    const { app } = buildApp(db);

    const res = await post(app, '/checkout/address', await guestWithCart(), { address, contactEmail: 'g@example.com' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { field } });
  });

  // Request-body shape (savedAddressId XOR address) is enforced. Not an STP
  // v1.1 test case.
  it.each([
    ['both savedAddressId and address', { savedAddressId: '3f1c2a9e-8d4b-4c1a-9e2f-5b7d6a1c0e44', address: ADDRESS }],
    ['neither', {}],
    ['a non-object body', [1, 2]],
  ])('rejects a body with %s with 400', async (_what, body) => {
    const { app } = buildApp(db);

    const res = await post(app, '/checkout/address', user('u-shape'), body);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  // Malformed JSON returns 400 VALIDATION_ERROR. Not an STP v1.1 test case.
  it('returns 400 for malformed JSON', async () => {
    const { app } = buildApp(db);

    const res = await post(app, '/checkout/address', { ...user('u-json'), 'Content-Type': 'application/json' }, '{"address":');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  // STP TC-CHK-004 (FR-4.2): Verify a new shipping address (and, for a guest, a
  // contact email) is collected and echoed in the checkout session.
  // (partial: a guest without a contact email gets 400)
  it('requires contactEmail from a guest (FR-3.7, FR-4.16)', async () => {
    const { app } = buildApp(db);

    const res = await post(app, '/checkout/address', await guestWithCart(), { address: ADDRESS });

    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'contactEmail' });
  });

  // A malformed contact email returns 400. Not an STP v1.1 test case.
  it('rejects a malformed contactEmail', async () => {
    const { app } = buildApp(db);

    const res = await post(app, '/checkout/address', await guestWithCart(), { address: ADDRESS, contactEmail: 'not-an-email' });

    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'contactEmail' });
  });

  // A guest's savedAddressId is refused without calling Auth. TC-CHK-006
  // expects 400 here, but this asserts 401, so it does not verify TC-CHK-006.
  // Not an STP v1.1 test case.
  it("does not let a guest use a saved address (FR-4.4; ICD v1.2 expects 400, not 401)", async () => {
    const { app, addressBook } = buildApp(db);

    const res = await post(app, '/checkout/address', await guestWithCart(), {
      savedAddressId: '3f1c2a9e-8d4b-4c1a-9e2f-5b7d6a1c0e44',
    });

    expect(res.status).toBe(401);
    expect(addressBook.getSavedAddress).not.toHaveBeenCalled();
  });

  // STP TC-CHK-006 (FR-4.4): Verify a registered user can select a saved
  // address by savedAddressId, a guest supplying savedAddressId gets 400, and
  // another user's or a nonexistent address gets 403 FORBIDDEN.
  // (partial: a registered user selects a saved address)
  it("uses a registered user's saved address from the Auth Service (FR-4.4, AUTH-INT-01; TC-CHK-006)", async () => {
    const { app, addressBook } = buildApp(db);
    addressBook.getSavedAddress.mockResolvedValue({ ...ADDRESS, line2: null });
    await seedUserCart(db, 'user-saved', [{ productId, quantity: 1 }]);
    const headers = user('user-saved');

    const res = await post(app, '/checkout/address', headers, { savedAddressId: '3f1c2a9e-8d4b-4c1a-9e2f-5b7d6a1c0e44' });

    expect(res.status).toBe(200);
    expect(res.body.shippingAddress).toEqual({ ...ADDRESS, line2: null });
    expect(res.body.contactEmail).toBe('user-saved@example.com');
    // AUTH-INT-01 gets the user's own token, so the Auth Service can check ownership.
    expect(addressBook.getSavedAddress).toHaveBeenCalledWith(
      '3f1c2a9e-8d4b-4c1a-9e2f-5b7d6a1c0e44',
      headers.Authorization?.slice('Bearer '.length),
    );
  });

  // Saved-address lookup errors pass through unchanged. TC-CHK-006 expects a
  // uniform 403, but this asserts 404 for a missing address, so it does not
  // verify TC-CHK-006. Not an STP v1.1 test case.
  it.each([
    [403, new ApiError(403, 'FORBIDDEN', 'Access denied.')],
    [404, new ApiError(404, 'RESOURCE_NOT_FOUND', 'Address not found.')],
  ])('passes on %i from the saved-address lookup (ICD v1.2 expects a uniform 403)', async (status, error) => {
    const { app, addressBook } = buildApp(db);
    addressBook.getSavedAddress.mockRejectedValue(error);
    await seedUserCart(db, `user-${status}`, [{ productId, quantity: 1 }]);

    const res = await post(app, '/checkout/address', user(`user-${status}`), {
      savedAddressId: '3f1c2a9e-8d4b-4c1a-9e2f-5b7d6a1c0e44',
    });

    expect(res.status).toBe(status);
  });

  // STP TC-SEC-007 (SRS §3.6.3): Verify unauthenticated requests to protected
  // endpoints return 401 with no data disclosed. (partial: POST
  // /checkout/address returns 401 UNAUTHORIZED)
  //
  // STP TC-INT-005 (SRS §3.1.3): Verify each service verifies tokens locally
  // with the Auth public key, without calling Auth, and rejects bad signatures,
  // expired tokens, a foreign signing key, and a refresh token used as an
  // access token. (partial: a bad signature and a refresh token are rejected)
  it.each([
    ['no credentials', {}],
    ['an unknown guest token', guest('no-such-token')],
    ['a malformed Authorization header', { Authorization: 'Token abc' }],
    ['a wrongly signed token', { Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.bad' }],
    ['a refresh token', user('u-refresh', { token_type: 'refresh' })],
  ])('rejects %s with 401 (ICD §4.1)', async (_what, headers) => {
    const { app } = buildApp(db);

    const res = await post(app, '/checkout/address', headers, { address: ADDRESS, contactEmail: 'g@example.com' });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  // An expired guest cart token returns 401. Not an STP v1.1 test case.
  it('rejects an expired guest cart with 401', async () => {
    const { app } = buildApp(db);
    const { token, cartId } = await seedGuestCart(db, [{ productId, quantity: 1 }]);
    await db.query(`UPDATE carts SET expires_at = now() - interval '1 minute' WHERE id = $1`, [cartId]);

    const res = await post(app, '/checkout/address', guest(token), { address: ADDRESS, contactEmail: 'g@example.com' });

    expect(res.status).toBe(401);
  });

  // Both credentials present means the registered user wins. Not an STP v1.1
  // test case.
  it('treats a request with both credentials as the registered user (ICD §4.1)', async () => {
    const { app } = buildApp(db);
    const guestHeaders = await guestWithCart();
    // This user has no cart, so acting as them means an empty cart.
    const res = await post(app, '/checkout/address', { ...guestHeaders, ...user('user-without-cart') }, { address: ADDRESS });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CART_EMPTY');
  });

  // STP TC-CHK-004 (FR-4.2): Verify ... that an empty cart returns 409
  // CART_EMPTY. (partial: the CART_EMPTY case)
  it('returns 409 CART_EMPTY for a cart with no items', async () => {
    const { app } = buildApp(db);
    const { token } = await seedGuestCart(db, []);

    const res = await post(app, '/checkout/address', guest(token), { address: ADDRESS, contactEmail: 'g@example.com' });

    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ code: 'CART_EMPTY', message: 'Your cart is empty.', details: {} });
  });

  // STP TC-CHK-002 (FR-4.1): Verify an out-of-order step returns 409
  // CHECKOUT_STEP_OUT_OF_ORDER naming the required step, that re-submitting an
  // earlier step clears later ones, and that a cart change after review returns
  // 409 SUMMARY_STALE. (partial: re-submitting the address clears the payment
  // step)
  it('clears the payment step when the address is re-submitted (ICD §4.2)', async () => {
    const { app } = buildApp(db);
    const headers = await guestWithCart();
    const first = await walkToReview(app, headers);

    const again = await post(app, '/checkout/address', headers, { address: ADDRESS, contactEmail: 'g@example.com' });
    const summary = await get(app, '/checkout/summary', headers);

    expect(again.body.checkoutId).toBe(first.checkoutId);
    expect(summary.status).toBe(409);
    expect(summary.body.error.details).toEqual({ requiredStep: 'PAYMENT' });
  });

  // A new session (new checkoutId) starts after the old one expired. Not an
  // STP v1.1 test case.
  it('starts a new session with a new checkoutId after the old one expired', async () => {
    const { app } = buildApp(db);
    const { token, cartId } = await seedGuestCart(db, [{ productId, quantity: 1 }]);
    const body = { address: ADDRESS, contactEmail: 'g@example.com' };
    const first = await post(app, '/checkout/address', guest(token), body);
    await db.query(`UPDATE checkout_sessions SET expires_at = now() - interval '1 second' WHERE cart_id = $1`, [cartId]);

    const second = await post(app, '/checkout/address', guest(token), body);

    expect(second.status).toBe(200);
    expect(second.body.checkoutId).not.toBe(first.body.checkoutId);
  });
});

describe('GET /checkout/payment-methods (CHK-EXT-02)', () => {
  // STP TC-CHK-007 (FR-4.5): Verify GET /checkout/payment-methods returns the
  // methods enabled by PAYMENT_METHODS_ENABLED and that one can be selected.
  // (partial: listing the default methods; selection is tested in CHK-EXT-03)
  it('lists the enabled payment methods (FR-4.5; TC-CHK-007)', async () => {
    const { app } = buildApp(db);

    const res = await get(app, '/checkout/payment-methods', user('u-pm'));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      paymentMethods: [
        { method: 'CARD', displayName: 'Credit or debit card', tokenization: 'GATEWAY_CLIENT_SDK' },
        { method: 'DIGITAL_WALLET', displayName: 'Digital wallet', tokenization: 'GATEWAY_CLIENT_SDK' },
      ],
    });
  });

  // STP TC-CHK-007 (FR-4.5): Verify GET /checkout/payment-methods returns the
  // methods enabled by PAYMENT_METHODS_ENABLED. (partial: the list follows
  // PAYMENT_METHODS_ENABLED)
  it('lists only what PAYMENT_METHODS_ENABLED allows', async () => {
    const { app } = buildApp(db, { config: { ...DEFAULT_CONFIG, paymentMethodsEnabled: ['CARD'] } });

    const res = await get(app, '/checkout/payment-methods', await guestWithCart());

    expect(res.body.paymentMethods.map((m: { method: string }) => m.method)).toEqual(['CARD']);
  });

  // STP TC-SEC-007 (SRS §3.6.3): Verify unauthenticated requests to protected
  // endpoints return 401 with no data disclosed. (partial: GET
  // /checkout/payment-methods returns 401)
  it('requires credentials', async () => {
    const res = await get(buildApp(db).app, '/checkout/payment-methods', {});

    expect(res.status).toBe(401);
  });
});

describe('POST /checkout/payment-method (CHK-EXT-03)', () => {
  async function atAddressStep() {
    const { token, cartId } = await seedGuestCart(db, [{ productId, quantity: 2 }]);
    const headers = guest(token);
    const { app, paymentGateway } = buildApp(db);
    await post(app, '/checkout/address', headers, { address: ADDRESS, contactEmail: 'g@example.com' });
    return { app, headers, cartId, paymentGateway };
  }

  // STP TC-CHK-002 (FR-4.1): Verify an out-of-order step returns 409
  // CHECKOUT_STEP_OUT_OF_ORDER naming the required step. (partial: payment
  // selection before the address step)
  it('returns 409 before the address step (FR-4.1, ICD §4.2; TC-CHK-002)', async () => {
    const { app } = buildApp(db);

    const res = await post(app, '/checkout/payment-method', await guestWithCart(), { method: 'CARD', paymentToken: 'tok_visa' });

    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({
      code: 'CHECKOUT_STEP_OUT_OF_ORDER',
      message: 'Complete the shipping address step first.',
      details: { requiredStep: 'ADDRESS' },
    });
  });

  // STP TC-CHK-009 (FR-4.6): Verify payment selection only describes the token
  // (brand and last4) with no authorization or charge recorded by the gateway
  // stub, that raw card fields return 400 and are not logged, and that an
  // invalid token returns 422. (partial: the token is described as brand/last4
  // and not echoed; no gateway authorization check)
  //
  // STP TC-CHK-007 (FR-4.5): Verify ... that one [enabled method] can be
  // selected. (partial: CARD is selected)
  it('records the method and returns only display details (FR-4.5, FR-4.6; TC-CHK-009)', async () => {
    const { app, headers } = await atAddressStep();

    const res = await post(app, '/checkout/payment-method', headers, { method: 'CARD', paymentToken: 'tok_visa_secret' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      step: 'PAYMENT_COMPLETE',
      nextStep: 'REVIEW',
      paymentMethod: { method: 'CARD', brand: 'VISA', last4: '4242', expiryMonth: 12, expiryYear: 2030 },
    });
    expect(JSON.stringify(res.body)).not.toContain('tok_visa_secret');
  });

  // STP TC-SEC-004 (SRS §3.6.3): Verify full card numbers and security codes
  // are never received, stored, or logged, and that only brand and last four
  // digits are retained. (partial: raw card fields are refused, not logged, and
  // not stored in the checkout session)
  //
  // STP TC-CHK-009 (FR-4.6): Verify ... that raw card fields return 400 and are
  // not logged. (partial: the raw-card-field case)
  it('refuses raw card fields and never logs them (ICD §9.2; TC-SEC-004)', async () => {
    const logged: unknown[] = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => logged.push(...args));
    }
    const { app, headers } = await atAddressStep();

    const res = await post(app, '/checkout/payment-method', headers, {
      method: 'CARD',
      paymentToken: 'tok_visa',
      cardNumber: '4111111111111111',
      cvv: '123',
    });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('4111111111111111');
    expect(JSON.stringify(logged)).not.toContain('4111111111111111');
    const { rows } = await db.query(
      `SELECT count(*)::int AS n FROM checkout_sessions WHERE payment_method::text LIKE '%4111%'`,
    );
    expect(rows[0]).toEqual({ n: 0 });
  });

  // STP TC-CHK-008 (FR-4.5): Verify selecting a method that is not enabled
  // returns 400 VALIDATION_ERROR. (partial: asserts 400 on field "method"; the
  // error code is not checked)
  it('rejects a payment method that is not enabled', async () => {
    const { app, headers } = await atAddressStep();

    const res = await post(app, '/checkout/payment-method', headers, { method: 'BITCOIN', paymentToken: 'tok_x' });

    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'method' });
  });

  // STP TC-CHK-009 (FR-4.6): Verify ... that an invalid token returns 422.
  // (partial: the invalid-token case)
  it('returns 422 PAYMENT_TOKEN_INVALID for a token the gateway rejects', async () => {
    const { app, headers } = await atAddressStep();

    const res = await post(app, '/checkout/payment-method', headers, { method: 'CARD', paymentToken: 'tok_invalid' });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PAYMENT_TOKEN_INVALID');
  });

  // Gateway outage during payment selection returns 502. Not an STP v1.1 test
  // case.
  it('returns 502 when the gateway is unavailable', async () => {
    const { app, headers } = await atAddressStep();

    const res = await post(app, '/checkout/payment-method', headers, { method: 'CARD', paymentToken: 'tok_unavailable' });

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('PAYMENT_GATEWAY_UNAVAILABLE');
  });

  // STP TC-CHK-003 (FR-4.1): Verify a checkout session older than
  // CHECKOUT_SESSION_TTL_SECONDS returns 410 CHECKOUT_SESSION_EXPIRED and its
  // stored payment token is discarded. (partial: the 410 at payment selection;
  // token discard is not checked)
  it('returns 410 once the session has expired (ICD §4.2)', async () => {
    const { app, headers, cartId } = await atAddressStep();
    await db.query(`UPDATE checkout_sessions SET expires_at = now() - interval '1 second' WHERE cart_id = $1`, [cartId]);

    const res = await post(app, '/checkout/payment-method', headers, { method: 'CARD', paymentToken: 'tok_visa' });

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('CHECKOUT_SESSION_EXPIRED');
  });
});

describe('GET /checkout/summary (CHK-EXT-04)', () => {
  // STP TC-CHK-002 (FR-4.1): Verify an out-of-order step returns 409
  // CHECKOUT_STEP_OUT_OF_ORDER naming the required step. (partial: review
  // before the payment step names PAYMENT)
  it('returns 409 before the payment step (FR-4.1, ICD §4.2)', async () => {
    const { app } = buildApp(db);
    const headers = await guestWithCart();
    await post(app, '/checkout/address', headers, { address: ADDRESS, contactEmail: 'g@example.com' });

    const res = await get(app, '/checkout/summary', headers);

    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ requiredStep: 'PAYMENT' });
  });

  // STP TC-CHK-002 (FR-4.1): Verify an out-of-order step returns 409
  // CHECKOUT_STEP_OUT_OF_ORDER naming the required step. (partial: review
  // before the address step names ADDRESS)
  it('returns 409 before the address step', async () => {
    const res = await get(buildApp(db).app, '/checkout/summary', await guestWithCart());

    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ requiredStep: 'ADDRESS' });
  });

  // STP TC-CHK-014 (FR-4.9): Verify the summary itemizes products, quantities,
  // unit prices, line totals, subtotal, tax, shipping fee, and total, that the
  // arithmetic follows Checkout ICD Table 6-7, and that a summaryVersion is
  // returned.
  it('itemizes prices, tax, shipping, and total for review (FR-4.9, Table 6-7; TC-CHK-014)', async () => {
    const { app } = buildApp(db);
    const headers = await guestWithCart();

    const summary = await walkToReview(app, headers);

    expect(summary).toMatchObject({
      step: 'REVIEWED',
      items: [{ productId, name: 'Organic Bananas (1 lb)', quantity: 2, unitPrice: '4.99', lineTotal: '9.98' }],
      subtotal: '9.98',
      tax: '0.80',
      shippingFee: '5.00',
      total: '15.78',
      currency: 'USD',
      shippingAddress: ADDRESS,
      paymentMethod: { method: 'CARD', brand: 'VISA', last4: '4242' },
    });
    expect(summary.summaryVersion).toMatch(/^sv_[0-9a-f]{16}$/);
  });

  // STP TC-CHK-014 (FR-4.9): Verify ... that a summaryVersion is returned.
  // (partial: summaryVersion is stable until the cart changes, and totals are
  // recomputed)
  it('keeps the same summaryVersion until something changes', async () => {
    const { app } = buildApp(db);
    const { token, cartId } = await seedGuestCart(db, [{ productId, quantity: 2 }]);
    const first = await walkToReview(app, guest(token));

    const again = await get(app, '/checkout/summary', guest(token));
    await db.query('UPDATE cart_items SET quantity = 3 WHERE cart_id = $1', [cartId]);
    const changed = await get(app, '/checkout/summary', guest(token));

    expect(again.body.summaryVersion).toBe(first.summaryVersion);
    expect(changed.body.summaryVersion).not.toBe(first.summaryVersion);
    expect(changed.body.subtotal).toBe('14.97');
  });

  // STP TC-CHK-014 (FR-4.9): Verify ... that the arithmetic follows Checkout
  // ICD Table 6-7. (partial: configured tax rate, shipping fee, and half-up
  // rounding)
  it('uses the configured tax rate and shipping fee', async () => {
    const { app } = buildApp(db, { config: { ...DEFAULT_CONFIG, taxRate: '0.0625', shippingFee: '0.00' } });

    const summary = await walkToReview(app, await guestWithCart());

    // 9.98 x 0.0625 = 0.62375, rounded half-up to 0.62.
    expect(summary).toMatchObject({ subtotal: '9.98', tax: '0.62', shippingFee: '0.00', total: '10.60' });
  });

  // STP TC-INT-005 (SRS §3.1.3): Verify each service verifies tokens locally
  // with the Auth public key, without calling Auth, and rejects bad signatures,
  // expired tokens, a foreign signing key, and a refresh token used as an
  // access token. (partial: RS256 verification with the public key; a token
  // without token_type and an HS256 token are rejected)
  it('verifies RS256 access tokens from the Auth Service when JWT_PUBLIC_KEY is set', async () => {
    const { generateKeyPairSync } = await import('node:crypto');
    const jwt = (await import('jsonwebtoken')).default;
    const keys = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const { app } = buildApp(db, { tokens: { jwtPublicKey: keys.publicKey } });
    const sign = (claims: object, key: string = keys.privateKey) =>
      `Bearer ${jwt.sign({ sub: 'rs-user', ...claims }, key, { algorithm: key === JWT_SECRET ? 'HS256' : 'RS256', issuer: 'freshcart-auth-service' })}`;

    const ok = await get(app, '/checkout/payment-methods', { Authorization: sign({ token_type: 'access' }) });
    const noType = await get(app, '/checkout/payment-methods', { Authorization: sign({}) });
    const hs256 = await get(app, '/checkout/payment-methods', { Authorization: sign({ token_type: 'access' }, JWT_SECRET) });

    expect(ok.status).toBe(200);
    expect(noType.status).toBe(401);
    expect(hs256.status).toBe(401);
  });
});
