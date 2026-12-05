import { randomUUID } from 'node:crypto';

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { TransactionalDb } from '@ecommerce/shared';

import {
  PaymentGatewayUnavailableError,
  PaymentTokenInvalidError,
  checkoutAttemptKey,
} from '../src/integrations/payment-gateway.ts';

import {
  ADDRESS,
  buildApp,
  confirm,
  count,
  createTestDb,
  get,
  guest,
  inventoryOf,
  post,
  seedGuestCart,
  seedProduct,
  seedUserCart,
  user,
  walkToReview,
} from './helpers.ts';
import type { TestDb } from './helpers.ts';

// Checkout step 4 (POST /checkout/confirm) and Idempotency-Key handling.
// Traces to STP v1.1 (docs/stp.md) §13.4 TC-CHK-001..003, TC-CHK-010..013,
// TC-CHK-015..020, TC-CHK-024, plus §13.1 TC-ACC-031, TC-ACC-032, §13.3
// TC-CART-013..017, §13.5 TC-INT-001..004, TC-INT-009, §13.6 TC-DB-002,
// TC-DB-007, and §13.7 TC-REL-002 (several partial; see each test).
// The acting cart comes from a fake Cart Service CART-INT-01 (helpers.ts
// fakeCartService) reached through the real HTTP client.
// "ICD" in comments and test titles means the Checkout/Order Service ICD
// v1.2 (docs/icd/checkout-order-service.md) unless another version is named.

let db: TestDb;

// Starting PGlite can be slow when every workspace's tests run at once.
beforeAll(async () => {
  db = await createTestDb();
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
});

/** A guest with 2 x $4.99 of a product that has `inventory` in stock, at the review step. */
async function reviewedGuest({ inventory = 10, paymentToken = 'tok_visa' } = {}) {
  const productId = await seedProduct(db, { inventory });
  const { token, cartId } = await seedGuestCart(db, [{ productId, quantity: 2 }]);
  const built = buildApp(db);
  const summary = await walkToReview(built.app, guest(token), { paymentToken });
  return { ...built, headers: guest(token), cartId, productId, summary };
}

/** ICD §4.3: after any failed confirm, nothing has changed. */
async function expectNothingChanged(cartId: string, productId: string, inventory: number) {
  // Each test seeds its own product, so no order line for it means no order.
  expect(await count(db, 'order_items WHERE product_id = $1', [productId])).toBe(0);
  expect(await inventoryOf(db, productId)).toBe(inventory);
  const { rows } = await db.query('SELECT status FROM cart.carts WHERE id = $1', [cartId]);
  expect(rows[0]).toEqual({ status: 'ACTIVE' });
  expect(await count(db, 'cart.cart_items WHERE cart_id = $1', [cartId])).toBe(1);
}

describe('POST /checkout/confirm (CHK-EXT-05)', () => {
  // STP TC-CHK-001 (FR-4.1): Verify the checkout proceeds through address,
  // payment selection, review, and confirmation steps and completes
  // successfully when followed in order.
  //
  // STP TC-CART-013 (FR-3.7): Verify a guest can complete a purchase end to end
  // without an account, that the order has a null user_id, and that the
  // confirmation is sent to the supplied contact email.
  //
  // STP TC-CHK-015 (FR-4.10): Verify confirmation creates a persistent order
  // (status PLACED) with its order items and an AUTHORIZED payment whose amount
  // equals the order total.
  //
  // STP TC-INT-001 (SRS §3.1.3): Verify a successful authorization through the
  // payment-gateway stub leaves the order and payment records in a consistent,
  // correct state.
  //
  // STP TC-CART-014 (FR-3.8): Verify a guest's confirmation response includes
  // accountCreationOffer. (partial: the guest offer only)
  //
  // STP TC-CART-016 (FR-3.10): Verify a successful checkout converts the cart
  // into an order whose items, quantities, and unit prices match the cart lines
  // and their snapshots, and that the cart status becomes CONVERTED.
  //
  // STP TC-CART-017 (FR-3.11): Verify the converted cart's line items are
  // deleted. (partial: line items deleted and CART-INT-01 no longer resolves
  // the cart; GET /cart itself is the Cart Service's)
  //
  // STP TC-CHK-018 (FR-4.12): Verify the 201 confirmation presents the order
  // identifier and order details. (partial: guest case, no Location header)
  //
  // STP TC-CHK-019 (FR-4.13): Verify inventory is decremented by each ordered
  // quantity on confirmation. (partial: the decrement on success)
  //
  // STP TC-CHK-024 (FR-4.16): Verify ORDER_CONFIRMATION is sent after commit to
  // the account email (registered) or contact email (guest), and that no email
  // is sent for a rolled-back order. (partial: the guest case)
  //
  // STP TC-INT-003 (SRS §3.1.3 Email Delivery): Verify ... order-notification
  // emails are dispatched through the email adapter and recorded by the email
  // stub with the correct template and recipient. (partial: Checkout's
  // ORDER_CONFIRMATION; verification and password-reset emails are Auth's)
  //
  // STP TC-DB-002 (SRS §3.4): Verify inventory decrement, order creation,
  // payment recording, and cart clearing commit as one all-or-nothing
  // transaction. (partial: the success path commits all four; the injected
  // failures are in the TC-DB-002 test below)
  it('places a guest order in one transaction (FR-3.7, ICD §4.3; TC-CART-013, TC-DB-002, TC-INT-001)', async () => {
    const { app, headers, cartId, productId, summary, notifier, paymentGateway } = await reviewedGuest();
    const key = randomUUID();

    const res = await confirm(app, headers, summary.summaryVersion, key);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'PLACED',
      items: [{ productId, quantity: 2, unitPrice: '4.99', lineTotal: '9.98' }],
      subtotal: '9.98',
      tax: '0.80',
      shippingFee: '5.00',
      total: '15.78',
      currency: 'USD',
      shippingAddress: ADDRESS,
      payment: { method: 'CARD', brand: 'VISA', last4: '4242', status: 'AUTHORIZED' },
      confirmationEmailQueued: true,
      // FR-3.8: a guest is offered an account.
      accountCreationOffer: { offered: true, email: 'guest@example.com' },
    });
    // Guests can't view orders, so there's no Location.
    expect(res.headers.location).toBeUndefined();
    expect(res.headers['idempotent-replayed']).toBeUndefined();

    const orderId = res.body.orderId as string;
    // FR-4.13: stock went down by the quantity ordered.
    expect(await inventoryOf(db, productId)).toBe(8);
    // FR-3.10, FR-3.11: the cart was converted into the order and cleared.
    const { rows: cart } = await db.query('SELECT status FROM cart.carts WHERE id = $1', [cartId]);
    expect(cart[0]).toEqual({ status: 'CONVERTED' });
    expect(await count(db, 'cart.cart_items WHERE cart_id = $1', [cartId])).toBe(0);
    // FR-4.10, FR-4.11: order, address snapshot, items, history, and payment
    // were written (Checkout ICD §5.2).
    const { rows: order } = await db.query(
      `SELECT o.user_id, o.contact_email, o.total::text AS total, a.line1
       FROM orders o JOIN order_shipping_addresses a ON a.id = o.shipping_address_id WHERE o.id = $1`,
      [orderId],
    );
    expect(order[0]).toEqual({ user_id: null, contact_email: 'guest@example.com', total: '15.78', line1: ADDRESS.line1 });
    expect(await count(db, 'order_items WHERE order_id = $1', [orderId])).toBe(1);
    expect(
      await count(db, `order_status_history WHERE order_id = $1 AND from_status IS NULL AND to_status = 'PLACED'`, [orderId]),
    ).toBe(1);
    const { rows: payment } = await db.query(
      'SELECT status, amount::text AS amount, card_brand, card_last4, gateway_reference FROM payments WHERE order_id = $1',
      [orderId],
    );
    expect(payment[0]).toMatchObject({ status: 'AUTHORIZED', amount: '15.78', card_brand: 'VISA', card_last4: '4242' });
    // §5.6.1: authorized once, keyed by the checkout attempt key
    // sha256(checkoutId + Idempotency-Key), for the order total.
    expect(paymentGateway.authorizations).toEqual([
      { checkoutAttemptKey: checkoutAttemptKey(summary.checkoutId, key), amount: '15.78', currency: 'USD', paymentToken: 'tok_visa' },
    ]);
    expect((payment[0] as { gateway_reference: string }).gateway_reference).toMatch(/^gw_stub_/);
    expect(paymentGateway.voids).toEqual([]);
    // An address entered at checkout has no source saved address.
    expect(
      await count(db, 'order_shipping_addresses a JOIN orders o ON o.shipping_address_id = a.id WHERE o.id = $1 AND a.source_address_id IS NULL', [orderId]),
    ).toBe(1);
    // The single-use token is discarded once used.
    const { rows: session } = await db.query('SELECT step, payment_token_ref FROM checkout_sessions WHERE cart_id = $1', [
      cartId,
    ]);
    expect(session[0]).toEqual({ step: 'CONFIRMED', payment_token_ref: null });
    // FR-4.16, §5.8: ORDER_CONFIRMATION was queued to the contact email.
    expect(notifier.sent).toEqual([
      {
        to: 'guest@example.com',
        template: 'ORDER_CONFIRMATION',
        data: {
          orderId,
          status: 'PLACED',
          previousStatus: null,
          items: [{ name: 'Organic Bananas (1 lb)', quantity: 2, lineTotal: '9.98' }],
          total: '15.78',
          currency: 'USD',
        },
      },
    ]);
    // §8: the gateway time is reported.
    expect(res.headers['server-timing']).toMatch(/^gateway;dur=/);
    // FR-3.11: the converted cart is no longer the acting cart.
    const again = await confirm(app, headers, summary.summaryVersion);
    expect(again.status).toBe(401);
  });

  // STP TC-ACC-031 (FR-1.19): Verify every order placed by a registered user
  // is recorded against that user and retained. (partial: the order appears in
  // the user's history)
  //
  // STP TC-ACC-032 (FR-1.20): Verify GET /orders returns only the caller's
  // orders. (partial: the new order is listed)
  //
  // STP TC-CHK-018 (FR-4.12): Verify the 201 confirmation ... for a registered
  // user, [includes] a Location header for the new order. (partial: the
  // Location header)
  //
  // STP TC-CART-014 (FR-3.8): Verify ... that a registered user's
  // [accountCreationOffer] is null. (partial: the registered-user case)
  //
  // STP TC-CHK-024 (FR-4.16): Verify ORDER_CONFIRMATION is sent after commit to
  // the account email (registered) ... (partial: the registered case)
  it("places a registered user's order and adds it to their history (FR-1.19, FR-1.20; TC-ACC-031, TC-CHK-024)", async () => {
    const productId = await seedProduct(db);
    await seedUserCart(db, 'user-confirm', [{ productId, quantity: 1 }]);
    const { app, notifier } = buildApp(db);
    const headers = user('user-confirm');
    const summary = await walkToReview(app, headers);

    const res = await confirm(app, headers, summary.summaryVersion);
    const history = await get(app, '/orders', headers);

    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/orders/${res.body.orderId}`);
    expect(res.body.accountCreationOffer).toBeNull();
    expect(history.body.orders).toEqual([expect.objectContaining({ orderId: res.body.orderId, status: 'PLACED' })]);
    expect(notifier.sent).toEqual([
      expect.objectContaining({ to: 'user-confirm@example.com', template: 'ORDER_CONFIRMATION' }),
    ]);
  });

  // STP TC-CHK-006 (FR-4.4): Verify a registered user can select a saved
  // address by savedAddressId ... (partial: the order's address snapshot
  // records the saved address it was copied from, ICD §5.2)
  it('records the saved address an order was shipped to in its address snapshot (FR-4.4, ICD §5.2; TC-CHK-006)', async () => {
    const savedAddressId = '7d0e2c1a-3b4f-4a5d-9e6f-0a1b2c3d4e5f';
    const productId = await seedProduct(db);
    await seedUserCart(db, 'user-saved-order', [{ productId, quantity: 1 }]);
    const { app, addressBook } = buildApp(db);
    addressBook.getSavedAddress.mockResolvedValue({ ...ADDRESS, line2: null });
    const headers = user('user-saved-order');
    await post(app, '/checkout/address', headers, { savedAddressId });
    await post(app, '/checkout/payment-method', headers, { method: 'CARD', paymentToken: 'tok_visa' });
    const summary = await get(app, '/checkout/summary', headers);

    const res = await confirm(app, headers, summary.body.summaryVersion);

    expect(res.status).toBe(201);
    const { rows } = await db.query(
      `SELECT a.source_address_id FROM orders o JOIN order_shipping_addresses a ON a.id = o.shipping_address_id WHERE o.id = $1`,
      [res.body.orderId],
    );
    expect(rows[0]).toEqual({ source_address_id: savedAddressId });
  });

  // STP TC-CHK-002 (FR-4.1): Verify an out-of-order step returns 409
  // CHECKOUT_STEP_OUT_OF_ORDER naming the required step. (partial: confirming
  // before review names REVIEW)
  it('returns 409 before the order has been reviewed (FR-4.1, ICD §4.2)', async () => {
    const productId = await seedProduct(db);
    const { token } = await seedGuestCart(db, [{ productId, quantity: 1 }]);
    const { app } = buildApp(db);
    await post(app, '/checkout/address', guest(token), { address: ADDRESS, contactEmail: 'g@example.com' });

    const res = await confirm(app, guest(token), 'sv_anything');

    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ requiredStep: 'REVIEW' });
  });

  // STP TC-CHK-002 (FR-4.1): Verify ... that a cart change after review
  // returns 409 SUMMARY_STALE. (partial: the SUMMARY_STALE case)
  it('returns 409 SUMMARY_STALE if the cart changed after review (FR-4.9, ICD §4.2)', async () => {
    const { app, headers, cartId, productId, summary } = await reviewedGuest();
    await db.query('UPDATE cart.cart_items SET quantity = 1 WHERE cart_id = $1', [cartId]);

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SUMMARY_STALE');
    expect(await inventoryOf(db, productId)).toBe(10);
  });

  // An unknown summaryVersion returns 409 SUMMARY_STALE with no change. Not an
  // STP v1.1 test case.
  it('returns 409 SUMMARY_STALE for a summaryVersion the customer never saw', async () => {
    const { app, headers, cartId, productId } = await reviewedGuest();

    const res = await confirm(app, headers, 'sv_0000000000000000');

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SUMMARY_STALE');
    await expectNothingChanged(cartId, productId, 10);
  });

  // STP TC-CART-015 (FR-3.9): Verify that if inventory drops below a cart
  // quantity before confirmation, the pre-checkout re-check returns 409
  // INSUFFICIENT_INVENTORY listing the products and no payment is authorized.
  //
  // STP TC-CART-017 (FR-3.11): Verify ... a failed checkout leaves the cart
  // ACTIVE and unchanged. (partial: the failed-checkout case)
  it('refuses the order at the CART-INT-01 re-check, before authorizing, when stock ran out after review (FR-3.9, ICD §5.3; TC-CART-015)', async () => {
    const { app, headers, cartId, productId, summary, notifier, paymentGateway } = await reviewedGuest({ inventory: 10 });
    await db.query('UPDATE search.products SET inventory_count = 1 WHERE id = $1', [productId]);

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'INSUFFICIENT_INVENTORY', details: { productIds: [productId] } });
    await expectNothingChanged(cartId, productId, 1);
    expect(paymentGateway.authorizations).toEqual([]);
    expect(paymentGateway.voids).toEqual([]);
    expect(notifier.sent).toEqual([]);
  });

  // STP TC-CHK-019 (FR-4.13): Verify inventory is decremented by each ordered
  // quantity on confirmation and is unchanged when the order is rolled back.
  // (partial: the rollback case; the decrement is checked in the first test)
  //
  // STP TC-CHK-012 (FR-4.8): Verify that when the order transaction fails
  // after a successful authorization (e.g., inventory exhausted or a forced
  // database error), it rolls back and the authorization is voided with the
  // same checkout attempt key. (partial: the inventory-exhausted case; the
  // forced database errors are in the TC-DB-002 test)
  //
  // STP TC-CHK-024 (FR-4.16): Verify ... that no email is sent for a
  // rolled-back order. (partial: the rolled-back case)
  it('rolls back and voids when stock is taken while payment is being authorized (FR-4.8, FR-4.13; TC-CHK-012, TC-CHK-019)', async () => {
    const { app, headers, cartId, productId, summary, notifier, paymentGateway } = await reviewedGuest({ inventory: 10 });
    const approve = paymentGateway.authorize.bind(paymentGateway);
    paymentGateway.authorize = async (request, signal) => {
      // Another order takes the stock after CART-INT-01's re-check passed.
      await db.query('UPDATE search.products SET inventory_count = 1 WHERE id = $1', [productId]);
      return approve(request, signal);
    };
    const key = randomUUID();

    const res = await confirm(app, headers, summary.summaryVersion, key);

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'INSUFFICIENT_INVENTORY', details: { productIds: [productId] } });
    await expectNothingChanged(cartId, productId, 1);
    expect(await count(db, 'idempotency_keys WHERE key = $1', [key])).toBe(0);
    const attemptKey = checkoutAttemptKey(summary.checkoutId, key);
    expect(paymentGateway.authorizations.map((a) => a.checkoutAttemptKey)).toEqual([attemptKey]);
    expect(paymentGateway.voids).toEqual([{ checkoutAttemptKey: attemptKey, gatewayReference: expect.stringMatching(/^gw_stub_/) }]);
    expect(notifier.sent).toEqual([]);
  });

  // STP TC-CHK-012 (FR-4.8): Verify that when the order transaction fails
  // after a successful authorization ..., it rolls back and the authorization
  // is voided with the same checkout attempt key. (partial: the cart was
  // converted by a concurrent confirmation under another key, so the locked
  // cart is no longer ACTIVE: 409 CART_ALREADY_CONVERTED, ICD §5.3)
  it('voids an approved authorization when the cart was converted meanwhile: 409 CART_ALREADY_CONVERTED (FR-4.8, ICD §5.3; TC-CHK-012)', async () => {
    const { app, headers, cartId, productId, summary, paymentGateway } = await reviewedGuest();
    const approve = paymentGateway.authorize.bind(paymentGateway);
    paymentGateway.authorize = async (request, signal) => {
      await db.query(`UPDATE cart.carts SET status = 'CONVERTED' WHERE id = $1`, [cartId]);
      return approve(request, signal);
    };
    const key = randomUUID();

    const res = await confirm(app, headers, summary.summaryVersion, key);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CART_ALREADY_CONVERTED');
    expect(await count(db, 'order_items WHERE product_id = $1', [productId])).toBe(0);
    expect(await inventoryOf(db, productId)).toBe(10);
    const attemptKey = checkoutAttemptKey(summary.checkoutId, key);
    expect(paymentGateway.voids).toEqual([{ checkoutAttemptKey: attemptKey, gatewayReference: expect.stringMatching(/^gw_stub_/) }]);
  });

  // STP TC-CHK-011 (FR-4.7): Verify a decline returns 402 PAYMENT_DECLINED
  // with a declineCategory, an unreachable gateway returns 502, and a timeout
  // returns 504, each with no database change. (partial: the decline case)
  //
  // STP TC-INT-002 (SRS §3.1.3, §3.6.1): Verify a gateway decline or timeout is
  // handled gracefully, with no order left in a partial or inconsistent state.
  // (partial: the decline case)
  it.each([
    ['tok_decline_insufficient_funds', 'INSUFFICIENT_FUNDS'],
    ['tok_decline_expired', 'CARD_EXPIRED'],
    ['tok_decline_do_not_honor', 'DO_NOT_HONOR'],
    ['tok_decline_other', 'OTHER'],
  ])('changes nothing when the card is declined: %s (FR-4.7, ICD §5.6.3; TC-INT-002)', async (paymentToken, category) => {
    const { app, headers, cartId, productId, summary, paymentGateway } = await reviewedGuest({ paymentToken });

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(402);
    expect(res.body.error).toEqual({
      code: 'PAYMENT_DECLINED',
      message: 'Your payment was declined.',
      details: { declineCategory: category },
    });
    await expectNothingChanged(cartId, productId, 10);
    expect(await count(db, 'payments p JOIN order_items i ON i.order_id = p.order_id WHERE i.product_id = $1', [productId])).toBe(0);
    // A decline holds no funds, so there's nothing to release.
    expect(paymentGateway.voids).toEqual([]);
  });

  // STP TC-CHK-011 (FR-4.7): Verify ... a timeout returns 504 ... with no
  // database change. (partial: the timeout case)
  //
  // STP TC-CHK-013 (FR-4.8): Verify that an authorization approved but not
  // acknowledged (timeout) is voided with the checkout attempt key, and that a
  // failed void is logged without changing any order, payment, or inventory
  // state. (partial: the void and its key; failed-void logging is the next test)
  //
  // STP TC-INT-002 (SRS §3.1.3, §3.6.1): Verify a gateway decline or timeout is
  // handled gracefully, with no order left in a partial or inconsistent state.
  // (partial: the timeout case)
  it('rolls back and voids the authorization when the gateway times out (ICD §5.6.3; TC-INT-002)', async () => {
    const { app, headers, cartId, productId, summary, paymentGateway } = await reviewedGuest({ paymentToken: 'tok_timeout' });
    const key = randomUUID();

    const res = await confirm(app, headers, summary.summaryVersion, key);

    expect(res.status).toBe(504);
    expect(res.body.error.code).toBe('PAYMENT_GATEWAY_TIMEOUT');
    await expectNothingChanged(cartId, productId, 10);
    const attemptKey = checkoutAttemptKey(summary.checkoutId, key);
    expect(paymentGateway.authorizations.map((a) => a.checkoutAttemptKey)).toEqual([attemptKey]);
    expect(paymentGateway.voids).toEqual([{ checkoutAttemptKey: attemptKey, gatewayReference: null }]);
  });

  // STP TC-CHK-013 (FR-4.8): Verify ... that a failed void is logged without
  // changing any order, payment, or inventory state. (partial: the
  // failed-void case, both a void that throws and one the gateway refuses)
  it.each([
    ['throws', async () => {
      throw new PaymentGatewayUnavailableError();
    }],
    ['is not accepted', async () => false],
  ])('logs a void that %s and changes nothing (FR-4.8, ICD §5.6.3; TC-CHK-013)', async (_what, voidAuthorization) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, headers, cartId, productId, summary, paymentGateway } = await reviewedGuest({ paymentToken: 'tok_timeout' });
    paymentGateway.voidAuthorization = voidAuthorization;

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(504);
    await expectNothingChanged(cartId, productId, 10);
    expect(errors.mock.calls.flat().join(' ')).toMatch(/void/);
  });

  // STP TC-CHK-011 (FR-4.7): Verify ... an unreachable gateway returns 502 ...
  // with no database change. (partial: the unreachable-gateway case)
  it('rolls back when the gateway is unavailable (502), with nothing to void', async () => {
    const { app, headers, cartId, productId, summary, paymentGateway } = await reviewedGuest();
    paymentGateway.authorize = async () => {
      throw new PaymentGatewayUnavailableError();
    };

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('PAYMENT_GATEWAY_UNAVAILABLE');
    await expectNothingChanged(cartId, productId, 10);
    expect(paymentGateway.voids).toEqual([]);
  });

  // An invalid or reused token at authorization is 422 PAYMENT_TOKEN_INVALID
  // with no change (CHK-EXT-05, ICD §5.6.3). Not an STP v1.1 test case.
  it('returns 422 PAYMENT_TOKEN_INVALID when the gateway rejects the token at authorization', async () => {
    const { app, headers, cartId, productId, summary, paymentGateway } = await reviewedGuest();
    paymentGateway.authorize = async () => {
      throw new PaymentTokenInvalidError();
    };

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PAYMENT_TOKEN_INVALID');
    await expectNothingChanged(cartId, productId, 10);
    expect(paymentGateway.voids).toEqual([]);
  });

  // Retrying with another card after a decline succeeds. Not an STP v1.1 test
  // case.
  it('lets the customer retry with another card after a decline', async () => {
    const { app, headers, summary: declined } = await reviewedGuest({ paymentToken: 'tok_decline_insufficient_funds' });
    await confirm(app, headers, declined.summaryVersion);

    await post(app, '/checkout/payment-method', headers, { method: 'CARD', paymentToken: 'tok_visa' });
    const summary = await get(app, '/checkout/summary', headers);
    const res = await confirm(app, headers, summary.body.summaryVersion);

    expect(res.status).toBe(201);
  });

  // STP TC-INT-004 (SRS §3.1.3, §2.5): Verify an unavailable email service
  // never blocks or fails the originating request and that dispatch is
  // retried. (partial: the order is still placed; retry is not checked)
  it('still places the order if the email cannot be queued (FR-4.16, ICD §5.8; TC-INT-004)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, headers, summary, notifier } = await reviewedGuest();
    vi.spyOn(notifier, 'send').mockImplementation(() => {
      throw new Error('SMTP 503');
    });

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(201);
    expect(await count(db, 'orders WHERE id = $1', [res.body.orderId])).toBe(1);
  });

  // STP TC-CHK-003 (FR-4.1): Verify a checkout session older than
  // CHECKOUT_SESSION_TTL_SECONDS returns 410 CHECKOUT_SESSION_EXPIRED and its
  // stored payment token is discarded. (partial: at confirmation; the token is
  // discarded even though the order transaction never commits)
  it('returns 410 if the session expired before confirming, discarding the token (ICD §4.2; TC-CHK-003)', async () => {
    const { app, headers, cartId, productId, summary, paymentGateway } = await reviewedGuest();
    await db.query(`UPDATE checkout_sessions SET expires_at = now() - interval '1 second' WHERE cart_id = $1`, [cartId]);

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('CHECKOUT_SESSION_EXPIRED');
    await expectNothingChanged(cartId, productId, 10);
    const { rows } = await db.query('SELECT step, payment_token_ref FROM checkout_sessions WHERE cart_id = $1', [cartId]);
    expect(rows).toEqual([{ step: 'EXPIRED', payment_token_ref: null }]);
    expect(paymentGateway.authorizations).toEqual([]);
  });

  // After a cart is converted, a new confirmation under another key finds no
  // ACTIVE cart (ICD §5.3): 401 for a guest token, 409 CART_EMPTY for a
  // registered user. Not an STP v1.1 test case.
  it('refuses a second order from a converted cart: 401 for a guest, 409 CART_EMPTY for a user (ICD §5.3)', async () => {
    const { app, headers, summary } = await reviewedGuest();
    await confirm(app, headers, summary.summaryVersion);
    const productId = await seedProduct(db);
    await seedUserCart(db, 'user-twice', [{ productId, quantity: 1 }]);
    const userHeaders = user('user-twice');
    const userSummary = await walkToReview(app, userHeaders);
    await confirm(app, userHeaders, userSummary.summaryVersion);

    const guestAgain = await confirm(app, headers, summary.summaryVersion, randomUUID());
    const userAgain = await confirm(app, userHeaders, userSummary.summaryVersion, randomUUID());

    expect(guestAgain.status).toBe(401);
    expect(guestAgain.body.error.code).toBe('UNAUTHORIZED');
    expect(userAgain.status).toBe(409);
    expect(userAgain.body.error.code).toBe('CART_EMPTY');
  });
});

/**
 * The test database, recording what happens on it: 'BEGIN', 'COMMIT',
 * 'ROLLBACK', and 'write' for every INSERT, UPDATE, or DELETE, in or out of a
 * transaction. `failAt`, if given, makes the first statement inside a
 * transaction that matches it throw (TC-DB-002).
 */
function tracedDb(events: string[], failAt?: RegExp): TransactionalDb {
  const note = (text: string) => {
    const verb = text.trim().split(/\s+/)[0]?.toUpperCase() ?? '';
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(verb)) events.push(verb);
    else if (['INSERT', 'UPDATE', 'DELETE'].includes(verb)) events.push('write');
  };
  return {
    async query(text, values) {
      note(text);
      return db.query(text, values);
    },
    async connect() {
      const client = await db.connect();
      let failed = false;
      return {
        async query(text, values) {
          if (failAt && !failed && failAt.test(text)) {
            failed = true;
            throw new Error('injected failure');
          }
          note(text);
          return client.query(text, values);
        },
        release: (err) => client.release(err),
      };
    },
  };
}

/** Records the stub gateway's authorize and void calls into `events`. */
function traceGateway(gateway: ReturnType<typeof buildApp>['paymentGateway'], events: string[]) {
  const authorize = gateway.authorize.bind(gateway);
  const voidAuthorization = gateway.voidAuthorization.bind(gateway);
  gateway.authorize = async (request, signal) => {
    events.push('authorize');
    return authorize(request, signal);
  };
  gateway.voidAuthorization = async (request, signal) => {
    events.push('void');
    return voidAuthorization(request, signal);
  };
}

describe('order placement ordering (ICD §4.3)', () => {
  // STP TC-CHK-010 (FR-4.7): Verify payment is authorized at confirmation
  // before any order data is committed: the gateway stub records the
  // authorization before any order, payment, or inventory write.
  //
  // STP TC-DB-007 (SRS §3.4): Verify no payment-gateway call is made while a
  // database transaction is open: at order placement, authorization precedes
  // BEGIN ... (partial: the placement success path; the void-after-ROLLBACK
  // case is next, cancellation is in internal.test.ts)
  it('authorizes before BEGIN and before any write, then writes everything in one transaction (FR-4.7; TC-CHK-010, TC-DB-007)', async () => {
    const productId = await seedProduct(db);
    const { token } = await seedGuestCart(db, [{ productId, quantity: 1 }]);
    const reviewer = buildApp(db);
    const summary = await walkToReview(reviewer.app, guest(token));
    const events: string[] = [];
    const { app, paymentGateway } = buildApp(tracedDb(events));
    traceGateway(paymentGateway, events);

    const res = await confirm(app, guest(token), summary.summaryVersion);

    expect(res.status).toBe(201);
    const authorizeAt = events.indexOf('authorize');
    // Nothing was written before the authorization, and nothing is written
    // outside the one transaction that follows it.
    expect(events.slice(0, authorizeAt)).toEqual([]);
    expect(events[authorizeAt + 1]).toBe('BEGIN');
    expect(events.at(-1)).toBe('COMMIT');
    expect(events.slice(authorizeAt + 2, -1).every((e) => e === 'write')).toBe(true);
    expect(events.filter((e) => e === 'authorize' || e === 'void')).toEqual(['authorize']);
  });

  // STP TC-DB-007 (SRS §3.4): Verify ... at order placement ... any void
  // follows ROLLBACK. (partial: the placement failure path)
  it('voids only after ROLLBACK when the order transaction fails (FR-4.8; TC-DB-007)', async () => {
    const productId = await seedProduct(db, { inventory: 10 });
    const { token } = await seedGuestCart(db, [{ productId, quantity: 2 }]);
    const reviewer = buildApp(db);
    const summary = await walkToReview(reviewer.app, guest(token));
    const events: string[] = [];
    const { app, paymentGateway } = buildApp(tracedDb(events));
    traceGateway(paymentGateway, events);
    const approve = paymentGateway.authorize;
    paymentGateway.authorize = async (request, signal) => {
      const result = await approve(request, signal);
      await db.query('UPDATE search.products SET inventory_count = 0 WHERE id = $1', [productId]);
      return result;
    };

    const res = await confirm(app, guest(token), summary.summaryVersion);

    expect(res.status).toBe(409);
    expect(events.filter((e) => e !== 'write')).toEqual(['authorize', 'BEGIN', 'ROLLBACK', 'void']);
  });

  // STP TC-DB-007 (SRS §3.4): Verify no payment-gateway call is made while a
  // database transaction is open. (partial: a timed-out authorization is
  // voided and no transaction is ever opened, ICD §5.6.3)
  it('opens no transaction after a gateway timeout, voiding instead (ICD §5.6.3; TC-DB-007)', async () => {
    const productId = await seedProduct(db);
    const { token } = await seedGuestCart(db, [{ productId, quantity: 1 }]);
    const reviewer = buildApp(db);
    const summary = await walkToReview(reviewer.app, guest(token), { paymentToken: 'tok_timeout' });
    const events: string[] = [];
    const { app, paymentGateway } = buildApp(tracedDb(events));
    traceGateway(paymentGateway, events);

    const res = await confirm(app, guest(token), summary.summaryVersion);

    expect(res.status).toBe(504);
    expect(events).toEqual(['authorize', 'void']);
  });
});

describe('all-or-nothing order transaction (SRS §3.4)', () => {
  // STP TC-DB-002 (SRS §3.4): Verify inventory decrement, order creation,
  // payment recording, and cart clearing commit as one all-or-nothing
  // transaction, by injecting a failure at each step.
  //
  // STP TC-REL-002 (SRS §3.6.1): Verify checkout and payment-processing
  // failures roll back cleanly, leaving no partial or inconsistent state.
  //
  // STP TC-CHK-012 (FR-4.8): Verify that when the order transaction fails
  // after a successful authorization (e.g., ... a forced database error), it
  // rolls back and the authorization is voided with the same checkout attempt
  // key. (partial: the forced database errors)
  it.each([
    ['locking the cart', /FROM cart\.carts WHERE id = \$1 FOR UPDATE/],
    ['re-reading the session', /FROM checkout_sessions/],
    ['locking the products', /FROM search\.products/],
    ['decrementing inventory', /UPDATE search\.products/],
    ['writing the address snapshot', /INSERT INTO order_shipping_addresses/],
    ['inserting the order', /INSERT INTO orders/],
    ['inserting the order items', /INSERT INTO order_items/],
    ['recording the status history', /INSERT INTO order_status_history/],
    ['recording the payment', /INSERT INTO payments/],
    ['converting the cart', /UPDATE cart\.carts/],
    ['deleting the cart items', /DELETE FROM cart\.cart_items/],
    ['confirming the session', /UPDATE checkout_sessions/],
    ['storing the idempotency record', /INSERT INTO idempotency_keys/],
    ['committing', /^COMMIT/],
  ])('rolls back everything and voids when %s fails (TC-DB-002, TC-REL-002, TC-CHK-012)', async (_step, failAt) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const productId = await seedProduct(db, { inventory: 10 });
    const { token, cartId } = await seedGuestCart(db, [{ productId, quantity: 2 }]);
    const reviewer = buildApp(db);
    const summary = await walkToReview(reviewer.app, guest(token));
    const before = {
      orders: await count(db, 'orders'),
      addresses: await count(db, 'order_shipping_addresses'),
      payments: await count(db, 'payments'),
      history: await count(db, 'order_status_history'),
      keys: await count(db, 'idempotency_keys'),
    };
    const { app, paymentGateway, notifier } = buildApp(tracedDb([], failAt));
    const key = randomUUID();

    const res = await confirm(app, guest(token), summary.summaryVersion, key);

    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    await expectNothingChanged(cartId, productId, 10);
    expect({
      orders: await count(db, 'orders'),
      addresses: await count(db, 'order_shipping_addresses'),
      payments: await count(db, 'payments'),
      history: await count(db, 'order_status_history'),
      keys: await count(db, 'idempotency_keys'),
    }).toEqual(before);
    const { rows } = await db.query('SELECT step FROM checkout_sessions WHERE cart_id = $1', [cartId]);
    expect(rows).toEqual([{ step: 'REVIEWED' }]);
    const attemptKey = checkoutAttemptKey(summary.checkoutId, key);
    expect(paymentGateway.voids).toEqual([{ checkoutAttemptKey: attemptKey, gatewayReference: expect.stringMatching(/^gw_stub_/) }]);
    expect(notifier.sent).toEqual([]);

    // The cart and session are intact, so the same confirmation succeeds on retry.
    const retry = await confirm(reviewer.app, guest(token), summary.summaryVersion);
    expect(retry.status).toBe(201);
  });
});

describe('concurrent confirmations', () => {
  // STP TC-CHK-017 (FR-4.11): Verify every order, including orders confirmed
  // concurrently, receives a distinct order identifier.
  it('gives every order a distinct orderId, including concurrent ones (FR-4.11; TC-CHK-017)', async () => {
    const { app } = buildApp(db);
    const productId = await seedProduct(db, { inventory: 100 });
    const customers = [];
    for (let i = 0; i < 5; i += 1) {
      const { token } = await seedGuestCart(db, [{ productId, quantity: 1 }]);
      customers.push({ headers: guest(token), summary: await walkToReview(app, guest(token)) });
    }

    const results = await Promise.all(customers.map((c) => confirm(app, c.headers, c.summary.summaryVersion)));

    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    const ids = results.map((r) => r.body.orderId as string);
    expect(new Set(ids).size).toBe(5);
    expect(await count(db, 'orders WHERE id = ANY($1::uuid[])', [ids])).toBe(5);
    expect(await inventoryOf(db, productId)).toBe(95);
  });

  // STP TC-CHK-020 (FR-4.13): Verify that when two customers concurrently
  // confirm orders for the last units of a product, exactly one succeeds, the
  // other receives 409 INSUFFICIENT_INVENTORY with its authorization voided,
  // and inventory never goes negative.
  //
  // Both requests run concurrently. The stub gateway holds each authorization
  // until both have arrived, so both have passed the CART-INT-01 re-check
  // (stock 1 >= 1) and been authorized before either order transaction
  // starts: the race the inventory decrement must settle. PGlite has one
  // connection, so the two transactions then run one after the other, as
  // PostgreSQL's row lock on the product would make them.
  it('lets exactly one of two concurrent confirmations take the last unit; the other is voided (FR-4.13; TC-CHK-020)', async () => {
    // The first authorization waits at the barrier below until the second
    // arrives, and the gateway timeout is counting meanwhile: give it far more
    // than the default 200 ms, or a slow runner turns the first into a 504.
    const { app, paymentGateway, notifier, cartService } = buildApp(db, {}, { gatewayTimeoutMs: 30_000 });
    const productId = await seedProduct(db, { inventory: 1 });
    const first = await seedGuestCart(db, [{ productId, quantity: 1 }]);
    const second = await seedGuestCart(db, [{ productId, quantity: 1 }]);
    const firstSummary = await walkToReview(app, guest(first.token));
    const secondSummary = await walkToReview(app, guest(second.token));
    const cartChecks = cartService.calls.length;

    let arrived = 0;
    let bothArrived!: () => void;
    const barrier = new Promise<void>((resolve) => {
      bothArrived = resolve;
    });
    const approve = paymentGateway.authorize.bind(paymentGateway);
    paymentGateway.authorize = async (request, signal) => {
      arrived += 1;
      if (arrived === 2) bothArrived();
      await barrier;
      return approve(request, signal);
    };
    const keys = [randomUUID(), randomUUID()];

    const results = await Promise.all([
      confirm(app, guest(first.token), firstSummary.summaryVersion, keys[0]),
      confirm(app, guest(second.token), secondSummary.summaryVersion, keys[1]),
    ]);

    // Both passed the re-check and were authorized.
    expect(cartService.calls.length - cartChecks).toBe(2);
    expect(paymentGateway.authorizations).toHaveLength(2);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
    const loserIndex = results.findIndex((r) => r.status === 409);
    const loser = results[loserIndex] as (typeof results)[number];
    expect(loser.body.error).toMatchObject({ code: 'INSUFFICIENT_INVENTORY', details: { productIds: [productId] } });
    // The loser's authorization, and only it, is voided with its attempt key.
    const loserSession = loserIndex === 0 ? firstSummary : secondSummary;
    expect(paymentGateway.voids).toEqual([
      {
        checkoutAttemptKey: checkoutAttemptKey(loserSession.checkoutId, keys[loserIndex] as string),
        gatewayReference: expect.stringMatching(/^gw_stub_/),
      },
    ]);
    expect(await inventoryOf(db, productId)).toBe(0);
    expect(await count(db, 'order_items WHERE product_id = $1', [productId])).toBe(1);
    const loserCart = loserIndex === 0 ? first.cartId : second.cartId;
    const { rows } = await db.query('SELECT status FROM cart.carts WHERE id = $1', [loserCart]);
    expect(rows).toEqual([{ status: 'ACTIVE' }]);
    expect(notifier.sent).toHaveLength(1);
  });

  // STP TC-CHK-016 (FR-4.10): Verify a retry with the same Idempotency-Key
  // returns the original 201 with Idempotent-Replayed: true and creates no
  // second order or authorization. (partial: a concurrent retry; both share
  // the checkout attempt key, so the gateway's idempotency gives one
  // authorization, which is not voided, ICD §5.3)
  it('answers a concurrent retry with the same key with the replayed order, voiding nothing (ICD §5.3, §9.6; TC-CHK-016)', async () => {
    const { app, headers, productId, summary, paymentGateway } = await reviewedGuest();
    const key = randomUUID();

    const [a, b] = await Promise.all([
      confirm(app, headers, summary.summaryVersion, key),
      confirm(app, headers, summary.summaryVersion, key),
    ]);

    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.orderId).toBe(b.body.orderId);
    expect([a.headers['idempotent-replayed'], b.headers['idempotent-replayed']]).toContain('true');
    expect(await count(db, 'order_items WHERE product_id = $1', [productId])).toBe(1);
    expect(paymentGateway.voids).toEqual([]);
  });
});

describe('Cart Service unreachable (ICD §5.3)', () => {
  // STP TC-INT-009 (SRS §3.6.1): Verify that when the Auth, Cart, or Product
  // Search Service is unreachable, dependent requests return 502
  // DEPENDENCY_UNAVAILABLE and change no state. (partial: the Cart Service at
  // the summary and confirm steps; confirm authorizes nothing)
  it('returns 502 DEPENDENCY_UNAVAILABLE at summary and confirm, authorizing and changing nothing (TC-INT-009)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, headers, cartId, productId, summary, paymentGateway, cartService } = await reviewedGuest();
    cartService.unreachable = true;

    const summaryRes = await get(app, '/checkout/summary', headers);
    const confirmRes = await confirm(app, headers, summary.summaryVersion);

    expect([summaryRes.status, confirmRes.status]).toEqual([502, 502]);
    expect(confirmRes.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
    await expectNothingChanged(cartId, productId, 10);
    expect(paymentGateway.authorizations).toEqual([]);
    const { rows } = await db.query('SELECT step FROM checkout_sessions WHERE cart_id = $1', [cartId]);
    expect(rows).toEqual([{ step: 'REVIEWED' }]);
  });
});

describe('Idempotency-Key (ICD §9.6)', () => {
  // STP TC-CHK-016 (FR-4.10): Verify a retry with the same Idempotency-Key
  // returns the original 201 with Idempotent-Replayed: true and creates no
  // second order or authorization. (partial: the replay case; no second order,
  // authorization, inventory decrement, or email)
  it('replays the original response for a retry, without a second order or charge (TC-CHK-016)', async () => {
    const { app, headers, productId, summary, notifier, paymentGateway } = await reviewedGuest();
    const key = randomUUID();

    const first = await confirm(app, headers, summary.summaryVersion, key);
    const retry = await confirm(app, headers, summary.summaryVersion, key);

    expect(retry.status).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.body).toEqual(first.body);
    expect(retry.body.confirmationEmailQueued).toBe(true);
    expect(await count(db, 'order_items WHERE product_id = $1', [productId])).toBe(1);
    expect(await inventoryOf(db, productId)).toBe(8);
    expect(paymentGateway.authorizations).toHaveLength(1);
    expect(notifier.sent).toHaveLength(1);
  });

  // STP TC-CHK-016 (FR-4.10): Verify ... that a failed attempt is not stored
  // (a retry after it is processed anew). (partial: the failed-attempt case)
  it('stores nothing for a failed attempt, so a retry with the same key is processed anew (ICD §9.6; TC-CHK-016)', async () => {
    const { app, headers, summary: declined } = await reviewedGuest({ paymentToken: 'tok_decline_insufficient_funds' });
    const key = randomUUID();
    const failed = await confirm(app, headers, declined.summaryVersion, key);

    await post(app, '/checkout/payment-method', headers, { method: 'CARD', paymentToken: 'tok_visa' });
    const summary = await get(app, '/checkout/summary', headers);
    const retry = await confirm(app, headers, summary.body.summaryVersion, key);

    expect(failed.status).toBe(402);
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBeUndefined();
  });

  // STP TC-CHK-016 (FR-4.10): Verify ... that reuse with a different body
  // returns 409 IDEMPOTENCY_KEY_REUSED. (partial: the different-body case)
  it('returns 409 IDEMPOTENCY_KEY_REUSED for the same key with a different body', async () => {
    const { app, headers, summary } = await reviewedGuest();
    const key = randomUUID();
    await confirm(app, headers, summary.summaryVersion, key);

    const res = await confirm(app, headers, 'sv_different', key);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  // The same key from a different customer returns 409 IDEMPOTENCY_KEY_REUSED
  // (ICD §9.6). Not an STP v1.1 test case.
  it('returns 409 IDEMPOTENCY_KEY_REUSED for the same key from someone else', async () => {
    const first = await reviewedGuest();
    const second = await reviewedGuest();
    const key = randomUUID();
    await confirm(first.app, first.headers, first.summary.summaryVersion, key);

    const res = await confirm(second.app, second.headers, first.summary.summaryVersion, key);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  // An Idempotency-Key expires after 24 hours. Not an STP v1.1 test case.
  it('accepts a key again after 24 hours', async () => {
    const first = await reviewedGuest();
    const key = randomUUID();
    const original = await confirm(first.app, first.headers, first.summary.summaryVersion, key);
    await db.query(
      `UPDATE idempotency_keys SET created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour' WHERE key = $1`,
      [key],
    );
    const second = await reviewedGuest();

    const res = await confirm(second.app, second.headers, second.summary.summaryVersion, key);

    expect(res.status).toBe(201);
    expect(res.headers['idempotent-replayed']).toBeUndefined();
    expect(res.body.orderId).not.toBe(original.body.orderId);
  });

  // STP TC-CHK-016 (FR-4.10): Verify ... that a missing key returns 400.
  // (partial: the missing-key case; malformed keys are also checked)
  it.each([
    ['missing', undefined],
    ['not a UUID', 'abc'],
    ['not version 4', '9b2e4f10-6c3a-1d8e-a1b7-2f0c9d8e7a61'],
  ])('returns 400 when the key is %s', async (_what, key) => {
    const { app, headers, summary } = await reviewedGuest();
    const req = post(app, '/checkout/confirm', key ? { ...headers, 'Idempotency-Key': key } : headers, {
      summaryVersion: summary.summaryVersion,
    });

    const res = await req;

    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'Idempotency-Key' });
  });
});
