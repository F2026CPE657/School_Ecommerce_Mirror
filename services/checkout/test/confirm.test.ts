import { randomUUID } from 'node:crypto';

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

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
  expect(await count(db, 'orders WHERE cart_id = $1', [cartId])).toBe(0);
  expect(await inventoryOf(db, productId)).toBe(inventory);
  const { rows } = await db.query('SELECT status FROM carts WHERE id = $1', [cartId]);
  expect(rows[0]).toEqual({ status: 'ACTIVE' });
  expect(await count(db, 'cart_items WHERE cart_id = $1', [cartId])).toBe(1);
}

describe('POST /checkout/confirm (CHK-EXT-05)', () => {
  it('places a guest order in one transaction (FR-3.7, ICD §4.3; TC-CART-013, TC-DB-002, TC-INT-001)', async () => {
    const { app, headers, cartId, productId, summary, notifier } = await reviewedGuest();

    const res = await confirm(app, headers, summary.summaryVersion);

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
    const { rows: cart } = await db.query('SELECT status FROM carts WHERE id = $1', [cartId]);
    expect(cart[0]).toEqual({ status: 'CONVERTED' });
    expect(await count(db, 'cart_items WHERE cart_id = $1', [cartId])).toBe(0);
    // FR-4.10, FR-4.11: order, items, history, and payment were written.
    const { rows: order } = await db.query(
      'SELECT user_id, total::text AS total, ship_line1 FROM orders WHERE id = $1',
      [orderId],
    );
    expect(order[0]).toEqual({ user_id: null, total: '15.78', ship_line1: ADDRESS.line1 });
    expect(await count(db, 'order_items WHERE order_id = $1', [orderId])).toBe(1);
    expect(await count(db, `order_status_history WHERE order_id = $1 AND status = 'PLACED'`, [orderId])).toBe(1);
    const { rows: payment } = await db.query(
      'SELECT status, amount::text AS amount, last4, gateway_reference FROM payments WHERE order_id = $1',
      [orderId],
    );
    expect(payment[0]).toMatchObject({ status: 'AUTHORIZED', amount: '15.78', last4: '4242' });
    // The single-use token is discarded once used.
    const { rows: session } = await db.query('SELECT step, payment_token FROM checkout_sessions WHERE cart_id = $1', [
      cartId,
    ]);
    expect(session[0]).toEqual({ step: 'CONFIRMED', payment_token: null });
    // FR-4.16: the confirmation email was queued.
    expect(notifier.orderConfirmed).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'guest@example.com', orderId, total: '15.78' }),
    );
  });

  it("places a registered user's order and adds it to their history (FR-1.19, FR-1.20; TC-ACC-031)", async () => {
    const productId = await seedProduct(db);
    await seedUserCart(db, 'user-confirm', [{ productId, quantity: 1 }]);
    const { app } = buildApp(db);
    const headers = user('user-confirm');
    const summary = await walkToReview(app, headers);

    const res = await confirm(app, headers, summary.summaryVersion);
    const history = await get(app, '/orders', headers);

    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/orders/${res.body.orderId}`);
    expect(res.body.accountCreationOffer).toBeNull();
    expect(history.body.orders).toEqual([expect.objectContaining({ orderId: res.body.orderId, status: 'PLACED' })]);
  });

  it('returns 409 before the order has been reviewed (FR-4.1, ICD §4.2)', async () => {
    const productId = await seedProduct(db);
    const { token } = await seedGuestCart(db, [{ productId, quantity: 1 }]);
    const { app } = buildApp(db);
    await post(app, '/checkout/address', guest(token), { address: ADDRESS, contactEmail: 'g@example.com' });

    const res = await confirm(app, guest(token), 'sv_anything');

    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ requiredStep: 'REVIEW' });
  });

  it('returns 409 SUMMARY_STALE if the cart changed after review (FR-4.9, ICD §4.2)', async () => {
    const { app, headers, cartId, productId, summary } = await reviewedGuest();
    await db.query('UPDATE cart_items SET quantity = 1 WHERE cart_id = $1', [cartId]);

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SUMMARY_STALE');
    expect(await inventoryOf(db, productId)).toBe(10);
  });

  it('returns 409 SUMMARY_STALE for a summaryVersion the customer never saw', async () => {
    const { app, headers, cartId, productId } = await reviewedGuest();

    const res = await confirm(app, headers, 'sv_0000000000000000');

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SUMMARY_STALE');
    await expectNothingChanged(cartId, productId, 10);
  });

  it('refuses the whole order when stock ran out after review (FR-4.13, ICD §5.5; TC-CHK-019, TC-CHK-020)', async () => {
    const { app, headers, cartId, productId, summary, notifier } = await reviewedGuest({ inventory: 10 });
    await db.query('UPDATE products SET inventory_count = 1 WHERE id = $1', [productId]);

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'INSUFFICIENT_INVENTORY', details: { productIds: [productId] } });
    await expectNothingChanged(cartId, productId, 1);
    expect(notifier.orderConfirmed).not.toHaveBeenCalled();
  });

  it.each([
    ['tok_decline_insufficient_funds', 'INSUFFICIENT_FUNDS'],
    ['tok_decline_expired', 'CARD_EXPIRED'],
    ['tok_decline_do_not_honor', 'DO_NOT_HONOR'],
    ['tok_decline_other', 'OTHER'],
  ])('rolls everything back when the card is declined: %s (FR-4.7, ICD §5.6.3; TC-INT-002)', async (paymentToken, category) => {
    const { app, headers, cartId, productId, summary, paymentGateway } = await reviewedGuest({ paymentToken });

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(402);
    expect(res.body.error).toEqual({
      code: 'PAYMENT_DECLINED',
      message: 'Your payment was declined.',
      details: { declineCategory: category },
    });
    await expectNothingChanged(cartId, productId, 10);
    expect(await count(db, 'payments p JOIN orders o ON o.id = p.order_id WHERE o.cart_id = $1', [cartId])).toBe(0);
    // A decline holds no funds, so there's nothing to release.
    expect(paymentGateway.voided).toEqual([]);
  });

  it('rolls back and voids the authorization when the gateway times out (ICD §5.6.3; TC-INT-002)', async () => {
    const { app, headers, cartId, productId, summary, paymentGateway } = await reviewedGuest({ paymentToken: 'tok_timeout' });

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(504);
    expect(res.body.error.code).toBe('PAYMENT_GATEWAY_TIMEOUT');
    await expectNothingChanged(cartId, productId, 10);
    expect(paymentGateway.voided).toHaveLength(1);
  });

  it('rolls back when the gateway is unavailable (502)', async () => {
    const { app, headers, cartId, productId, summary, paymentGateway } = await reviewedGuest();
    paymentGateway.authorize = async () => {
      const { PaymentGatewayUnavailableError } = await import('../src/integrations/payment-gateway.ts');
      throw new PaymentGatewayUnavailableError();
    };

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('PAYMENT_GATEWAY_UNAVAILABLE');
    await expectNothingChanged(cartId, productId, 10);
  });

  it('lets the customer retry with another card after a decline', async () => {
    const { app, headers, summary: declined } = await reviewedGuest({ paymentToken: 'tok_decline_insufficient_funds' });
    await confirm(app, headers, declined.summaryVersion);

    await post(app, '/checkout/payment-method', headers, { method: 'CARD', paymentToken: 'tok_visa' });
    const summary = await get(app, '/checkout/summary', headers);
    const res = await confirm(app, headers, summary.body.summaryVersion);

    expect(res.status).toBe(201);
  });

  it('still places the order if the email cannot be queued (FR-4.16, ICD §5.8; TC-INT-004)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, headers, summary, notifier } = await reviewedGuest();
    notifier.orderConfirmed.mockImplementation(() => {
      throw new Error('SMTP 503');
    });

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(201);
    expect(await count(db, 'orders WHERE id = $1', [res.body.orderId])).toBe(1);
  });

  it('returns 410 if the session expired before confirming', async () => {
    const { app, headers, cartId, productId, summary } = await reviewedGuest();
    await db.query(`UPDATE checkout_sessions SET expires_at = now() - interval '1 second' WHERE cart_id = $1`, [cartId]);

    const res = await confirm(app, headers, summary.summaryVersion);

    expect(res.status).toBe(410);
    await expectNothingChanged(cartId, productId, 10);
  });

  it('returns 409 CART_ALREADY_CONVERTED for a second order from the same cart', async () => {
    const { app, headers, summary } = await reviewedGuest();
    await confirm(app, headers, summary.summaryVersion);

    const res = await confirm(app, headers, summary.summaryVersion, randomUUID());

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CART_ALREADY_CONVERTED');
  });
});

describe('Idempotency-Key (ICD §9.6)', () => {
  it('replays the original response for a retry, without a second order or charge (TC-REL-002)', async () => {
    const { app, headers, cartId, productId, summary, notifier } = await reviewedGuest();
    const key = randomUUID();

    const first = await confirm(app, headers, summary.summaryVersion, key);
    const retry = await confirm(app, headers, summary.summaryVersion, key);

    expect(retry.status).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.body).toEqual(first.body);
    expect(await count(db, 'orders WHERE cart_id = $1', [cartId])).toBe(1);
    expect(await inventoryOf(db, productId)).toBe(8);
    expect(notifier.orderConfirmed).toHaveBeenCalledTimes(1);
  });

  it('returns 409 IDEMPOTENCY_KEY_REUSED for the same key with a different body', async () => {
    const { app, headers, summary } = await reviewedGuest();
    const key = randomUUID();
    await confirm(app, headers, summary.summaryVersion, key);

    const res = await confirm(app, headers, 'sv_different', key);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('returns 409 IDEMPOTENCY_KEY_REUSED for the same key from someone else', async () => {
    const first = await reviewedGuest();
    const second = await reviewedGuest();
    const key = randomUUID();
    await confirm(first.app, first.headers, first.summary.summaryVersion, key);

    const res = await confirm(second.app, second.headers, first.summary.summaryVersion, key);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('accepts a key again after 24 hours', async () => {
    const first = await reviewedGuest();
    const key = randomUUID();
    const original = await confirm(first.app, first.headers, first.summary.summaryVersion, key);
    await db.query(`UPDATE idempotency_keys SET created_at = now() - interval '25 hours' WHERE key = $1`, [key]);
    const second = await reviewedGuest();

    const res = await confirm(second.app, second.headers, second.summary.summaryVersion, key);

    expect(res.status).toBe(201);
    expect(res.headers['idempotent-replayed']).toBeUndefined();
    expect(res.body.orderId).not.toBe(original.body.orderId);
  });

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
