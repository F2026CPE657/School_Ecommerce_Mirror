import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { CART_ID, PRODUCT_ID, app, scriptedDb, serviceAuth, userAuth } from './helpers.ts';

describe('service-to-service authentication', () => {
  it.each([
    ['no token', undefined],
    ["a client's access token", userAuth()],
    ['a token for a service other than Checkout', serviceAuth('gateway')],
    ['a wrongly signed service token', serviceAuth('checkout', 'not-the-secret')],
  ])('rejects a request with %s with 401', async (_what, header) => {
    const db = scriptedDb();
    const req = request(app(db)).get(`/internal/carts/${CART_ID}`);
    if (header) req.set('Authorization', header);

    const res = await req;

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('GET /internal/carts/{cartId} (CART-INT-01)', () => {
  it("returns the cart's contents for order conversion", async () => {
    const db = scriptedDb(
      [{ status: 'ACTIVE' }],
      [
        { id: 'i1', productId: PRODUCT_ID, name: 'Cheddar', quantity: 2, unitPriceSnapshot: '4.99', lineTotal: '9.98' },
      ],
    );

    const res = await request(app(db)).get(`/internal/carts/${CART_ID}`).set('Authorization', serviceAuth());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      cartId: CART_ID,
      status: 'ACTIVE',
      items: [{ productId: PRODUCT_ID, quantity: 2, unitPriceSnapshot: '4.99' }],
      subtotal: '9.98',
    });
  });

  it('returns 404 CART_NOT_FOUND for a cart that does not exist', async () => {
    const res = await request(app(scriptedDb([])))
      .get(`/internal/carts/${CART_ID}`)
      .set('Authorization', serviceAuth());

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('CART_NOT_FOUND');
  });

  it('returns 404 CART_NOT_FOUND for a cart ID that is not a UUID', async () => {
    const res = await request(app(scriptedDb())).get('/internal/carts/42').set('Authorization', serviceAuth());

    expect(res.status).toBe(404);
  });

  it('returns 409 CART_ALREADY_CONVERTED for a converted cart', async () => {
    const res = await request(app(scriptedDb([{ status: 'CONVERTED' }])))
      .get(`/internal/carts/${CART_ID}`)
      .set('Authorization', serviceAuth());

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CART_ALREADY_CONVERTED');
  });
});

describe('POST /internal/carts/{cartId}/clear (CART-INT-02)', () => {
  it('empties the cart and marks it CONVERTED in one statement', async () => {
    const db = scriptedDb([{ cartId: CART_ID, status: 'CONVERTED' }]);

    const res = await request(app(db)).post(`/internal/carts/${CART_ID}/clear`).set('Authorization', serviceAuth());

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ cartId: CART_ID, status: 'CONVERTED' });
    expect(db.query).toHaveBeenCalledTimes(1);
    const [sql] = db.query.mock.calls[0] ?? [];
    expect(sql).toContain("SET status = 'CONVERTED'");
    expect(sql).toContain('DELETE FROM cart_items');
  });

  it('returns 409 CART_ALREADY_CONVERTED on a retry', async () => {
    const res = await request(app(scriptedDb([], [{ status: 'CONVERTED' }])))
      .post(`/internal/carts/${CART_ID}/clear`)
      .set('Authorization', serviceAuth());

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CART_ALREADY_CONVERTED');
  });

  it('returns 404 CART_NOT_FOUND for a cart that does not exist', async () => {
    const res = await request(app(scriptedDb([], [])))
      .post(`/internal/carts/${CART_ID}/clear`)
      .set('Authorization', serviceAuth());

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('CART_NOT_FOUND');
  });
});
