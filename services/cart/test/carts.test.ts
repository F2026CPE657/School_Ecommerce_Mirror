import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { ApiError } from '@ecommerce/shared';

import { createApp } from '../src/app.ts';
import { hashSessionToken, subtotal } from '../src/carts.ts';
import {
  CART_ID,
  CHEDDAR,
  ITEM_ID,
  JWT_SECRET,
  OTHER_CART_ID,
  PRODUCT_ID,
  app,
  catalogOf,
  scriptedDb,
  userAuth,
} from './helpers.ts';

// Cart external endpoints CART-EXT-01..04. Covers STP v1.1 §13.3 Shopping Cart
// (TC-CART-001..008, 011, 012, mostly partial) plus partial TC-INT-005,
// TC-INT-009 and TC-SEC-006 (docs/stp.md §13.3, §13.5, §13.8).

const ITEM = {
  id: ITEM_ID,
  productId: PRODUCT_ID,
  name: 'Sharp Cheddar Cheese',
  quantity: 2,
  unitPriceSnapshot: '4.99',
  lineTotal: '9.98',
};

describe('GET /cart (CART-EXT-01)', () => {
  // STP TC-CART-011 (FR-3.6): Verify a first guest request without a session
  // token receives a new token in the X-Cart-Session-Token response header
  // (partial: token issued in the header and absent from the body)
  it('creates a guest cart and issues a session token on a first-ever request', async () => {
    const db = scriptedDb([{ id: CART_ID }], []);

    const res = await request(app(db)).get('/cart');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ cartId: CART_ID, status: 'ACTIVE', items: [], subtotal: '0.00', itemCount: 0 });
    const token = String(res.headers['x-cart-session-token']);
    expect(token).toMatch(/^[\w-]{40,}$/);
    // Only the token's hash is stored.
    expect(db.query.mock.calls[0]?.[1]).toEqual([hashSessionToken(token)]);
  });

  // STP TC-CART-011 (FR-3.6): Verify resending the session token returns the
  // same cart (partial: existing cart returned, no new token issued)
  it("returns a guest's existing cart without issuing a new token", async () => {
    const db = scriptedDb([{ id: CART_ID }], [ITEM, { ...ITEM, id: 'x', quantity: 1, lineTotal: '0.69' }]);

    const res = await request(app(db)).get('/cart').set('X-Cart-Session-Token', 'abc');

    expect(res.status).toBe(200);
    expect(res.headers['x-cart-session-token']).toBeUndefined();
    expect(res.body).toMatchObject({ cartId: CART_ID, subtotal: '10.67', itemCount: 3 });
    expect(db.query.mock.calls[0]?.[1]).toEqual([hashSessionToken('abc')]);
  });

  // STP TC-CART-012 (FR-3.6): Verify a guest cart unused for
  // GUEST_CART_TTL_SECONDS is marked EXPIRED and that an unrecognized token
  // results in a new, empty guest cart (partial: unrecognized token gets a new
  // cart and token and the stale cart is marked EXPIRED; TTL not exercised)
  it('replaces an unknown or expired session token with a new cart and token', async () => {
    // Lookup misses, mark-expired, insert, items.
    const db = scriptedDb([], [], [{ id: CART_ID }], []);

    const res = await request(app(db)).get('/cart').set('X-Cart-Session-Token', 'stale');

    expect(res.status).toBe(200);
    expect(res.headers['x-cart-session-token']).toBeDefined();
    expect(res.headers['x-cart-session-token']).not.toBe('stale');
    expect(db.query.mock.calls[1]?.[0]).toContain("status = 'EXPIRED'");
  });

  // STP TC-CART-008 (FR-3.5): Verify an authenticated user's cart persists
  // across sessions and devices (partial: cart is looked up by the user ID in
  // the token, not by session; no second client is exercised)
  it("returns a registered user's persistent cart", async () => {
    const db = scriptedDb([{ id: CART_ID }], [ITEM]);

    const res = await request(app(db)).get('/cart').set('Authorization', userAuth('user-7'));

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ cartId: CART_ID, items: [ITEM], subtotal: '9.98', itemCount: 2 });
    expect(res.headers['x-cart-session-token']).toBeUndefined();
    expect(db.query.mock.calls[0]?.[1]).toEqual(['user-7']);
  });

  // Creates a cart on first use by a registered user. Not an STP v1.1 test case.
  it('creates an empty cart for a registered user who has none', async () => {
    const db = scriptedDb([], [{ id: CART_ID }], []);

    const res = await request(app(db)).get('/cart').set('Authorization', userAuth());

    expect(res.status).toBe(200);
    expect(res.body.cartId).toBe(CART_ID);
    expect(db.query.mock.calls[1]?.[0]).toContain('INSERT INTO carts (user_id)');
  });

  // Handles a lost cart-creation race. Not an STP v1.1 test case.
  it("reads the cart a concurrent request created when the user's insert loses the race", async () => {
    const db = scriptedDb([], [], [{ id: CART_ID }], []);

    const res = await request(app(db)).get('/cart').set('Authorization', userAuth());

    expect(res.status).toBe(200);
    expect(res.body.cartId).toBe(CART_ID);
  });

  // Bearer token takes precedence over the session token. Not an STP v1.1 test
  // case.
  it('prefers the bearer token when both credentials are sent', async () => {
    const db = scriptedDb([{ id: CART_ID }], []);

    await request(app(db)).get('/cart').set('Authorization', userAuth('user-7')).set('X-Cart-Session-Token', 'abc');

    expect(db.query.mock.calls[0]?.[1]).toEqual(['user-7']);
  });

  // STP TC-INT-005 (SRS §3.1.3): Verify each service verifies tokens locally and
  // rejects bad signatures and expired tokens (partial: malformed, expired,
  // subject-less, wrongly signed and non-bearer tokens get 401; HS256 test key,
  // not the Auth public key)
  it.each([
    ['malformed', 'Bearer not-a-jwt'],
    ['expired', `Bearer ${jwt.sign({ sub: 'user-1', exp: 1 }, JWT_SECRET)}`],
    ['missing its subject', `Bearer ${jwt.sign({}, JWT_SECRET)}`],
    ['wrongly signed', userAuth('user-1', 'not-the-secret')],
    ['not a bearer token', 'Basic dXNlcjpwYXNz'],
  ])('returns 401 for an access token that is %s', async (_what, header) => {
    const res = await request(app(scriptedDb())).get('/cart').set('Authorization', header);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  // Fails closed when no JWT secret is configured. Not an STP v1.1 test case.
  it('returns 401 for every access token when JWT_SECRET is not configured', async () => {
    const res = await request(createApp(scriptedDb(), { catalog: catalogOf() }))
      .get('/cart')
      .set('Authorization', userAuth());

    expect(res.status).toBe(401);
  });

  // Database failure surfaces as 500. Not an STP v1.1 test case (TC-INT-006
  // expects 503 SERVICE_UNAVAILABLE).
  it('returns 500 when the database is unreachable', async () => {
    const res = await request(app(scriptedDb())).get('/cart').set('Authorization', userAuth());

    expect(res.status).toBe(500);
  });
});

describe('POST /cart/items (CART-EXT-02)', () => {
  // STP TC-CART-001 (FR-3.1): Verify a product can be added in a specified
  // quantity and that its current price is captured as the line's
  // unit_price_snapshot (201).
  //
  // STP TC-CART-002 (FR-3.1): Verify adding a product already in the cart
  // increments its quantity (partial: the insert is an ON CONFLICT (cart_id,
  // product_id) DO UPDATE upsert; an actual second add is not exercised)
  it('adds a product with its current price and name snapshotted', async () => {
    const db = scriptedDb([{ id: CART_ID }], [ITEM]);
    const catalog = catalogOf(CHEDDAR);

    const res = await request(app(db, catalog))
      .post('/cart/items')
      .set('Authorization', userAuth())
      .send({ productId: PRODUCT_ID, quantity: 2 });

    expect(res.status).toBe(201);
    expect(res.body).toEqual(ITEM);
    expect(catalog.getProduct).toHaveBeenCalledWith(PRODUCT_ID);
    const [sql, values] = db.query.mock.calls[1] ?? [];
    expect(sql).toContain('ON CONFLICT (cart_id, product_id) DO UPDATE');
    expect(values).toEqual([CART_ID, PRODUCT_ID, 'Sharp Cheddar Cheese', '4.99', 2, 40]);
  });

  // STP TC-CART-011 (FR-3.6): Verify a first guest request without a session
  // token receives a new token in the X-Cart-Session-Token response header
  // (partial: first add issues the header)
  it("creates a guest's cart and issues a session token on their first add", async () => {
    const db = scriptedDb([{ id: CART_ID }], [ITEM]);

    const res = await request(app(db)).post('/cart/items').send({ productId: PRODUCT_ID, quantity: 2 });

    expect(res.status).toBe(201);
    expect(res.headers['x-cart-session-token']).toBeDefined();
  });

  // STP TC-CART-003 (FR-3.1): Verify a quantity below 1 returns 400 (partial:
  // zero/negative quantity clause; other rows check field validation)
  it.each([
    ['productId is missing', { quantity: 1 }, 'productId'],
    ['productId is not a UUID', { productId: 'cheddar', quantity: 1 }, 'productId'],
    ['quantity is missing', { productId: PRODUCT_ID }, 'quantity'],
    ['quantity is zero', { productId: PRODUCT_ID, quantity: 0 }, 'quantity'],
    ['quantity is negative', { productId: PRODUCT_ID, quantity: -1 }, 'quantity'],
    ['quantity is fractional', { productId: PRODUCT_ID, quantity: 1.5 }, 'quantity'],
    ['quantity is a string', { productId: PRODUCT_ID, quantity: '2' }, 'quantity'],
  ])('returns 400 when %s', async (_what, body, field) => {
    const res = await request(app(scriptedDb())).post('/cart/items').send(body);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { field } });
  });

  // Malformed JSON body is rejected with 400. Not an STP v1.1 test case.
  it('returns 400 for a malformed JSON body', async () => {
    const res = await request(app(scriptedDb()))
      .post('/cart/items')
      .set('Content-Type', 'application/json')
      .send('{"productId":');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  // STP TC-CART-003 (FR-3.1): Verify an unknown product returns 404
  // PRODUCT_NOT_FOUND (partial: this clause only)
  it("returns 404 PRODUCT_NOT_FOUND for a product that isn't in the catalog", async () => {
    const db = scriptedDb();

    const res = await request(app(db, catalogOf()))
      .post('/cart/items')
      .send({ productId: PRODUCT_ID, quantity: 1 });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('PRODUCT_NOT_FOUND');
    // No guest cart is created for a failed add.
    expect(db.query).not.toHaveBeenCalled();
  });

  // STP TC-CART-003 (FR-3.1): Verify a quantity above inventory returns 409
  // INSUFFICIENT_INVENTORY (partial: this clause only)
  it('returns 409 INSUFFICIENT_INVENTORY when asking for more than is in stock', async () => {
    const res = await request(app(scriptedDb()))
      .post('/cart/items')
      .send({ productId: PRODUCT_ID, quantity: 41 });

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'INSUFFICIENT_INVENTORY', details: { available: 40 } });
  });

  // STP TC-CART-003 (FR-3.1): Verify a quantity above inventory returns 409
  // INSUFFICIENT_INVENTORY (partial: increment of an existing line rejected)
  it('returns 409 when adding to an existing line item would exceed the stock', async () => {
    // The upsert's guard rejects the increment, so no row comes back.
    const db = scriptedDb([{ id: CART_ID }], []);

    const res = await request(app(db))
      .post('/cart/items')
      .set('Authorization', userAuth())
      .send({ productId: PRODUCT_ID, quantity: 30 });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_INVENTORY');
  });

  // STP TC-INT-009 (SRS §3.6.1): Verify that when the Product Search Service is
  // unreachable, dependent requests return 502 DEPENDENCY_UNAVAILABLE
  // (partial: add-to-cart only; "change no state" is not asserted)
  it('returns 502 DEPENDENCY_UNAVAILABLE when the Product Search Service is down', async () => {
    const catalog = {
      getProduct: async () => {
        throw new ApiError(502, 'DEPENDENCY_UNAVAILABLE', 'down');
      },
    };

    const res = await request(app(scriptedDb(), catalog))
      .post('/cart/items')
      .send({ productId: PRODUCT_ID, quantity: 1 });

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
  });
});

describe('PATCH /cart/items/{itemId} (CART-EXT-03)', () => {
  // STP TC-CART-006 (FR-3.3): Verify quantity can be increased and decreased
  // (partial: quantity set to 5 returns 200)
  //
  // STP TC-CART-007 (FR-3.4): Verify a later change does not alter an existing
  // line's snapshot price (partial: adjust leaves unit_price_snapshot alone)
  it("sets the item's quantity", async () => {
    // Item lookup, cart lookup, update.
    const db = scriptedDb([{ cartId: CART_ID, productId: PRODUCT_ID }], [{ id: CART_ID }], [{ ...ITEM, quantity: 5 }]);

    const res = await request(app(db))
      .patch(`/cart/items/${ITEM_ID}`)
      .set('Authorization', userAuth())
      .send({ quantity: 5 });

    expect(res.status).toBe(200);
    expect(res.body.quantity).toBe(5);
    expect(db.query.mock.calls[2]?.[1]).toEqual([ITEM_ID, 5]);
    // The price snapshot is left alone.
    expect(db.query.mock.calls[2]?.[0]).not.toContain('unit_price_snapshot =');
  });

  // STP TC-CART-006 (FR-3.3): Verify a quantity of 0 returns 400 (partial:
  // this clause only)
  it('returns 400 for an invalid quantity', async () => {
    const res = await request(app(scriptedDb())).patch(`/cart/items/${ITEM_ID}`).send({ quantity: 0 });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  // Nonexistent item returns 404 ITEM_NOT_FOUND. Not an STP v1.1 test case
  // (TC-CART-005 expects the same 403 FORBIDDEN as for another cart's item).
  it('returns 404 ITEM_NOT_FOUND for an item that does not exist', async () => {
    const res = await request(app(scriptedDb([])))
      .patch(`/cart/items/${ITEM_ID}`)
      .send({ quantity: 1 });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ITEM_NOT_FOUND');
  });

  // Non-UUID item ID returns 404 without a query. Not an STP v1.1 test case.
  it('returns 404 ITEM_NOT_FOUND for an item ID that is not a UUID, without querying', async () => {
    const res = await request(app(scriptedDb())).patch('/cart/items/42').send({ quantity: 1 });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ITEM_NOT_FOUND');
  });

  // STP TC-CART-005 (FR-3.2, FR-3.3): Verify PATCH of an item that is not in
  // the caller's cart returns 403 FORBIDDEN (partial: another cart's item only)
  //
  // STP TC-SEC-006 (SRS §3.6.3): Verify a user cannot access another user's cart
  // (partial: PATCH of another cart's item is refused)
  it("returns 403 FORBIDDEN for an item in someone else's cart", async () => {
    const db = scriptedDb([{ cartId: OTHER_CART_ID, productId: PRODUCT_ID }], [{ id: CART_ID }]);

    const res = await request(app(db))
      .patch(`/cart/items/${ITEM_ID}`)
      .set('Authorization', userAuth())
      .send({ quantity: 1 });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  // STP TC-CART-005 (FR-3.2, FR-3.3): Verify PATCH of an item that is not in
  // the caller's cart returns 403 FORBIDDEN (partial: guest with no cart)
  it('returns 403 FORBIDDEN to a guest with no cart', async () => {
    const db = scriptedDb([{ cartId: OTHER_CART_ID, productId: PRODUCT_ID }]);

    const res = await request(app(db)).patch(`/cart/items/${ITEM_ID}`).send({ quantity: 1 });

    expect(res.status).toBe(403);
  });

  // STP TC-CART-006 (FR-3.3): Verify that inventory + 1 returns 409 (partial:
  // this clause only; a quantity equal to inventory is not exercised)
  it('returns 409 INSUFFICIENT_INVENTORY for more than is in stock', async () => {
    const db = scriptedDb([{ cartId: CART_ID, productId: PRODUCT_ID }], [{ id: CART_ID }]);

    const res = await request(app(db))
      .patch(`/cart/items/${ITEM_ID}`)
      .set('Authorization', userAuth())
      .send({ quantity: 41 });

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'INSUFFICIENT_INVENTORY', details: { available: 40 } });
  });

  // Adjusting an item whose product left the catalog returns 409. Not an STP
  // v1.1 test case.
  it('returns 409 for a product that has left the catalog', async () => {
    const db = scriptedDb([{ cartId: CART_ID, productId: PRODUCT_ID }], [{ id: CART_ID }]);

    const res = await request(app(db, catalogOf()))
      .patch(`/cart/items/${ITEM_ID}`)
      .set('Authorization', userAuth())
      .send({ quantity: 1 });

    expect(res.status).toBe(409);
  });
});

describe('DELETE /cart/items/{itemId} (CART-EXT-04)', () => {
  // STP TC-CART-004 (FR-3.2): Verify a product can be removed entirely from the
  // cart regardless of its quantity (204).
  it('removes the item', async () => {
    const db = scriptedDb([{ cartId: CART_ID, productId: PRODUCT_ID }], [{ id: CART_ID }], []);

    const res = await request(app(db)).delete(`/cart/items/${ITEM_ID}`).set('Authorization', userAuth());

    expect(res.status).toBe(204);
    expect(db.query.mock.calls[2]).toEqual(['DELETE FROM cart_items WHERE id = $1', [ITEM_ID]]);
  });

  // Nonexistent item returns 404 ITEM_NOT_FOUND. Not an STP v1.1 test case
  // (TC-CART-005 expects the same 403 FORBIDDEN as for another cart's item).
  it('returns 404 ITEM_NOT_FOUND for an item that does not exist', async () => {
    const res = await request(app(scriptedDb([]))).delete(`/cart/items/${ITEM_ID}`).set('Authorization', userAuth());

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ITEM_NOT_FOUND');
  });

  // STP TC-CART-005 (FR-3.2, FR-3.3): Verify DELETE of an item that is not in
  // the caller's cart returns 403 FORBIDDEN (partial: another cart's item only)
  //
  // STP TC-SEC-006 (SRS §3.6.3): Verify a user cannot access another user's cart
  // (partial: DELETE of another cart's item is refused and nothing is deleted)
  it("returns 403 FORBIDDEN for an item in someone else's cart, and doesn't delete it", async () => {
    const db = scriptedDb([{ cartId: OTHER_CART_ID, productId: PRODUCT_ID }], [{ id: CART_ID }]);

    const res = await request(app(db)).delete(`/cart/items/${ITEM_ID}`).set('Authorization', userAuth());

    expect(res.status).toBe(403);
    expect(db.query).toHaveBeenCalledTimes(2);
  });
});

// STP TC-CART-007 (FR-3.4): Verify line totals and the cart subtotal are
// recalculated on every add, adjust, and remove (partial: subtotal arithmetic
// is exact decimal; recalculation per operation is not exercised)
describe('subtotal', () => {
  it('adds line totals exactly, without floating-point error', () => {
    expect(subtotal([{ lineTotal: '0.10' }, { lineTotal: '0.20' }])).toBe('0.30');
    expect(subtotal([{ lineTotal: '1234.05' }, { lineTotal: '0.95' }])).toBe('1235.00');
    expect(subtotal([])).toBe('0.00');
  });
});
