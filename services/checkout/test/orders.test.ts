import { randomUUID } from 'node:crypto';

import { beforeAll, describe, expect, it } from 'vitest';

import { withTransaction } from '../src/db.ts';
import { insertOrder, insertPayment } from '../src/order-store.ts';
import type { OrderStatus } from '../src/order-store.ts';
import { ADDRESS, buildApp, createTestDb, get, guest, seedGuestCart, seedProduct, user } from './helpers.ts';
import type { TestDb } from './helpers.ts';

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
      userId,
      cartId: randomUUID(),
      contactEmail: null,
      totals: { subtotal: '9.98', tax: '0.80', shippingFee: '5.00', total: '15.78', currency: 'USD' },
      shippingAddress: { ...ADDRESS, line2: null },
      items: [{ productId: randomUUID(), name: 'Organic Bananas (1 lb)', quantity, unitPrice: '4.99', lineTotal: '9.98' }],
    });
    await insertPayment(tx, {
      orderId,
      gatewayReference: 'gw_test',
      method: { method: 'CARD', brand: 'VISA', last4: '4242' },
      amount: '15.78',
      currency: 'USD',
    });
    await tx.query('UPDATE orders SET created_at = $2, status = $3, status_updated_at = $2 WHERE id = $1', [
      orderId,
      createdAt,
      status,
    ]);
  });
  return orderId;
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

describe('GET /orders (CHK-EXT-06)', () => {
  it("lists only the caller's orders, newest first (FR-1.20; TC-ACC-032, TC-SEC-007)", async () => {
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

  it('paginates', async () => {
    for (let i = 0; i < 5; i++) await seedOrder('page-user', { createdAt: daysAgo(i) });

    const res = await get(buildApp(db).app, '/orders?page=2&pageSize=2', user('page-user'));

    expect(res.body).toMatchObject({ page: 2, pageSize: 2, totalItems: 5, totalPages: 3 });
    expect(res.body.orders).toHaveLength(2);
  });

  it('filters by status', async () => {
    await seedOrder('filter-user', { status: 'DELIVERED' });
    await seedOrder('filter-user', { status: 'CANCELLED' });

    const res = await get(buildApp(db).app, '/orders?status=CANCELLED', user('filter-user'));

    expect(res.body.orders.map((o: { status: string }) => o.status)).toEqual(['CANCELLED']);
    expect(res.body.totalItems).toBe(1);
  });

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

  it('requires a registered user; a guest cart token is not enough', async () => {
    const productId = await seedProduct(db);
    const { token } = await seedGuestCart(db, [{ productId, quantity: 1 }]);

    const res = await get(buildApp(db).app, '/orders', guest(token));

    expect(res.status).toBe(401);
  });
});

describe('GET /orders/{orderId} (CHK-EXT-07)', () => {
  it('returns the full order with prices as paid and its status history (FR-1.21; TC-ACC-033)', async () => {
    const orderId = await seedOrder('detail-user');
    await db.query(`INSERT INTO order_status_history (order_id, status, changed_at) VALUES ($1, 'PROCESSING', now() + interval '1 hour')`, [
      orderId,
    ]);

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

  it("keeps the price paid even after the product's price changes (TC-DB-004)", async () => {
    const productId = await seedProduct(db, { price: '4.99' });
    const orderId = await seedOrder('price-user');
    await db.query(`UPDATE order_items SET product_id = $2 WHERE order_id = $1`, [orderId, productId]);
    await db.query(`UPDATE products SET price = 9.99 WHERE id = $1`, [productId]);

    const res = await get(buildApp(db).app, `/orders/${orderId}`, user('price-user'));

    expect(res.body.items[0].unitPrice).toBe('4.99');
  });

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

  it('rejects an orderId that is not a UUID with 400', async () => {
    const res = await get(buildApp(db).app, '/orders/42', user('any'));

    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'orderId' });
  });

  it('requires a token', async () => {
    const res = await get(buildApp(db).app, `/orders/${randomUUID()}`, {});

    expect(res.status).toBe(401);
  });
});

describe('GET /orders/{orderId}/status (CHK-EXT-08)', () => {
  it("returns the order's current status (FR-4.14, FR-4.15; TC-CHK-021, TC-CHK-023)", async () => {
    const orderId = await seedOrder('status-user', { status: 'SHIPPED' });

    const res = await get(buildApp(db).app, `/orders/${orderId}/status`, user('status-user'));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ orderId, status: 'SHIPPED', statusUpdatedAt: expect.any(String) });
  });

  it("returns 403 for someone else's order (TC-SEC-006)", async () => {
    const orderId = await seedOrder('status-owner');

    const res = await get(buildApp(db).app, `/orders/${orderId}/status`, user('status-intruder'));

    expect(res.status).toBe(403);
  });
});
