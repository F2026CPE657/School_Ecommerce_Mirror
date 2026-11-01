import { randomUUID } from 'node:crypto';

import { beforeAll, describe, expect, it } from 'vitest';

import { withTransaction } from '@ecommerce/shared';

import { insertOrder, insertPayment } from '../src/order-store.ts';
import type { OrderStatus } from '../src/order-store.ts';
import { ADDRESS, buildApp, createTestDb, get, guest, seedGuestCart, seedProduct, user, userUuid } from './helpers.ts';
import type { TestDb } from './helpers.ts';

// Order history, order detail, and order status endpoints. Traces to STP v1.1
// (docs/stp.md) §13.1 TC-ACC-031..033, §13.4 TC-CHK-023, §13.6 TC-DB-004, and
// §13.8 TC-SEC-006, TC-SEC-007 (several partial; see each test).
// "ICD" in comments and test titles means the Checkout/Order Service ICD
// v1.2 (docs/icd/checkout-order-service.md) unless another version is named.

let db: TestDb;

// Starting PGlite can be slow when every workspace's tests run at once.
beforeAll(async () => {
  db = await createTestDb();
}, 60_000);

/** Writes an order directly, as confirm would, with the given status and age. */
async function seedOrder(
  userId: string | null,
  { status = 'PLACED', createdAt = new Date(), quantity = 2 }: { status?: OrderStatus; createdAt?: Date; quantity?: number } = {},
): Promise<string> {
  const orderId = randomUUID();
  await withTransaction(db, async (tx) => {
    await insertOrder(tx, {
      orderId,
      userId: userId === null ? null : userUuid(userId),
      contactEmail: 'customer@example.com',
      totals: { subtotal: '9.98', tax: '0.80', shippingFee: '5.00', total: '15.78', currency: 'USD' },
      shippingAddress: { ...ADDRESS, line2: null },
      items: [{ productId: randomUUID(), name: 'Organic Bananas (1 lb)', quantity, unitPrice: '4.99', lineTotal: '9.98' }],
    });
    await insertPayment(tx, {
      orderId,
      gatewayReference: 'gw_test',
      method: { method: 'CARD', brand: 'VISA', last4: '4242' },
      amount: '15.78',
    });
    await tx.query('UPDATE orders SET created_at = $2, status = $3, updated_at = $2 WHERE id = $1', [
      orderId,
      createdAt,
      status,
    ]);
  });
  return orderId;
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

describe('GET /orders (CHK-EXT-06)', () => {
  // STP TC-ACC-032 (FR-1.20): Verify GET /orders returns only the caller's
  // orders, newest first, paginated, and filterable by status. (partial: only
  // the caller's orders, newest first, with the page envelope)
  //
  // STP TC-ACC-031 (FR-1.19): Verify ... that guest orders are not associated
  // with any user. (partial: a guest order is in no one's history)
  //
  // STP TC-SEC-006 (SRS §3.6.3): Verify a user cannot access another user's
  // ... orders. (partial: another user's orders are not listed)
  it("lists only the caller's orders, newest first (FR-1.20; TC-ACC-032, TC-SEC-006)", async () => {
    const older = await seedOrder('list-user', { createdAt: daysAgo(2) });
    const newer = await seedOrder('list-user', { createdAt: daysAgo(1), status: 'SHIPPED' });
    await seedOrder('someone-else');
    await seedOrder(null); // a guest order never shows up in anyone's history

    const res = await get(buildApp(db).app, '/orders', user('list-user'));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      orders: [
        { orderId: newer, status: 'SHIPPED', total: '15.78', currency: 'USD', itemCount: 2, createdAt: expect.any(String) },
        expect.objectContaining({ orderId: older, status: 'PLACED' }),
      ],
      page: 1,
      pageSize: 20,
      totalItems: 2,
      totalPages: 1,
    });
  });

  // STP TC-ACC-032 (FR-1.20): Verify GET /orders returns ... paginated
  // [results]. (partial: pagination)
  it('paginates', async () => {
    for (let i = 0; i < 5; i++) await seedOrder('page-user', { createdAt: daysAgo(i) });

    const res = await get(buildApp(db).app, '/orders?page=2&pageSize=2', user('page-user'));

    expect(res.body).toMatchObject({ page: 2, pageSize: 2, totalItems: 5, totalPages: 3 });
    expect(res.body.orders).toHaveLength(2);
  });

  // STP TC-ACC-032 (FR-1.20): Verify GET /orders returns ... [results]
  // filterable by status. (partial: status filter)
  it('filters by status', async () => {
    await seedOrder('filter-user', { status: 'DELIVERED' });
    await seedOrder('filter-user', { status: 'CANCELLED' });

    const res = await get(buildApp(db).app, '/orders?status=CANCELLED', user('filter-user'));

    expect(res.body.orders.map((o: { status: string }) => o.status)).toEqual(['CANCELLED']);
    expect(res.body.totalItems).toBe(1);
  });

  // Invalid paging and status query parameters return 400. Not an STP v1.1
  // test case.
  it.each([
    ['pageSize above 50', '?pageSize=51', 'pageSize'],
    ['page 0', '?page=0', 'page'],
    ['a non-numeric page', '?page=two', 'page'],
    ['an unknown status', '?status=LOST', 'status'],
  ])('rejects %s with 400', async (_what, query, field) => {
    const res = await get(buildApp(db).app, `/orders${query}`, user('bad-query-user'));

    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field });
  });

  // STP TC-SEC-007 (SRS §3.6.3): Verify unauthenticated requests to protected
  // endpoints return 401 with no data disclosed. (partial: GET /orders with
  // only a guest cart token returns 401)
  it('requires a registered user; a guest cart token is not enough', async () => {
    const productId = await seedProduct(db);
    const { token } = await seedGuestCart(db, [{ productId, quantity: 1 }]);

    const res = await get(buildApp(db).app, '/orders', guest(token));

    expect(res.status).toBe(401);
  });
});

describe('GET /orders/{orderId} (CHK-EXT-07)', () => {
  // STP TC-ACC-033 (FR-1.21): Verify a registered user can view the full
  // detail of any of their past orders (items, immutable unit prices, address
  // snapshot, payment summary, status history).
  it('returns the full order with prices as paid and its status history (FR-1.21; TC-ACC-033)', async () => {
    const orderId = await seedOrder('detail-user');
    await db.query(
      `INSERT INTO order_status_history (order_id, from_status, to_status, changed_at)
       VALUES ($1, 'PLACED', 'PROCESSING', now() + interval '1 hour')`,
      [orderId],
    );

    const res = await get(buildApp(db).app, `/orders/${orderId}`, user('detail-user'));

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      orderId,
      items: [{ name: 'Organic Bananas (1 lb)', quantity: 2, unitPrice: '4.99', lineTotal: '9.98' }],
      subtotal: '9.98',
      total: '15.78',
      shippingAddress: { ...ADDRESS, line2: null },
      payment: { method: 'CARD', brand: 'VISA', last4: '4242', status: 'AUTHORIZED' },
      statusHistory: [{ status: 'PLACED' }, { status: 'PROCESSING' }],
    });
  });

  // STP TC-DB-004 (SRS §3.4): Verify order_items.unit_price is an immutable
  // snapshot unaffected by later product price changes.
  it("keeps the price paid even after the product's price changes (TC-DB-004)", async () => {
    const productId = await seedProduct(db, { price: '4.99' });
    const orderId = await seedOrder('price-user');
    await db.query(`UPDATE order_items SET product_id = $2 WHERE order_id = $1`, [orderId, productId]);
    await db.query(`UPDATE search.products SET price = 9.99 WHERE id = $1`, [productId]);

    const res = await get(buildApp(db).app, `/orders/${orderId}`, user('price-user'));

    expect(res.body.items[0].unitPrice).toBe('4.99');
  });

  // STP TC-SEC-006 (SRS §3.6.3): Verify a user cannot access another user's
  // cart, profile, orders, or addresses in any authentication state, and that
  // owner-scoped resources return the same 403 FORBIDDEN whether they belong to
  // someone else or do not exist. (partial: GET /orders/{orderId})
  it("answers another user's order and a missing order with the same 403 (TC-SEC-006, ICD §9.3)", async () => {
    const orderId = await seedOrder('owner');
    const { app } = buildApp(db);

    const others = await get(app, `/orders/${orderId}`, user('intruder'));
    const missing = await get(app, `/orders/${randomUUID()}`, user('intruder'));

    expect(others.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(others.body).toEqual(missing.body);
    expect(others.body.error).toEqual({ code: 'FORBIDDEN', message: 'Access denied.', details: {} });
  });

  // STP TC-SEC-006 (SRS §3.6.3): Verify ... that owner-scoped resources
  // return the same 403 FORBIDDEN whether they belong to someone else or do
  // not exist. (partial: a malformed orderId gets that same 403, ICD §9.3)
  it.each(['/orders/42', '/orders/42/status'])('answers a malformed orderId on %s with the same 403 (ICD §9.3; TC-SEC-006)', async (path) => {
    const orderId = await seedOrder('malformed-owner');
    const { app } = buildApp(db);

    const malformed = await get(app, path, user('malformed-owner'));
    const others = await get(app, path.replace('42', orderId), user('malformed-intruder'));

    expect(malformed.status).toBe(403);
    expect(malformed.body).toEqual(others.body);
  });

  // STP TC-SEC-007 (SRS §3.6.3): Verify unauthenticated requests to protected
  // endpoints return 401 with no data disclosed. (partial: GET
  // /orders/{orderId} returns 401)
  it('requires a token', async () => {
    const res = await get(buildApp(db).app, `/orders/${randomUUID()}`, {});

    expect(res.status).toBe(401);
  });
});

describe('GET /orders/{orderId}/status (CHK-EXT-08)', () => {
  // STP TC-CHK-023 (FR-4.15): Verify a registered user can view an order's
  // current status, that another user's or a nonexistent order returns 403
  // FORBIDDEN, and that an unauthenticated request returns 401. (partial: the
  // owner views the current status)
  it("returns the order's current status (FR-4.14, FR-4.15; TC-CHK-023)", async () => {
    const orderId = await seedOrder('status-user', { status: 'SHIPPED' });

    const res = await get(buildApp(db).app, `/orders/${orderId}/status`, user('status-user'));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ orderId, status: 'SHIPPED', statusUpdatedAt: expect.any(String) });
  });

  // STP TC-CHK-023 (FR-4.15): Verify ... that another user's or a nonexistent
  // order returns 403 FORBIDDEN, and that an unauthenticated request returns
  // 401. (partial: the refusals; the owner's view is the test above)
  //
  // STP TC-SEC-006 (SRS §3.6.3): Verify a user cannot access another user's
  // ... orders. (partial: GET /orders/{orderId}/status)
  //
  // STP TC-SEC-007 (SRS §3.6.3): Verify unauthenticated requests to protected
  // endpoints return 401 with no data disclosed. (partial: GET
  // /orders/{orderId}/status)
  it("returns 403 for someone else's or a missing order and 401 without a token (FR-4.15; TC-CHK-023, TC-SEC-006)", async () => {
    const orderId = await seedOrder('status-owner');
    const { app } = buildApp(db);

    const others = await get(app, `/orders/${orderId}/status`, user('status-intruder'));
    const missing = await get(app, `/orders/${randomUUID()}/status`, user('status-intruder'));
    const anonymous = await get(app, `/orders/${orderId}/status`, {});

    expect(others.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(missing.body).toEqual(others.body);
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error.code).toBe('UNAUTHORIZED');
  });
});
