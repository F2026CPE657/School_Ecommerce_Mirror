import { generateKeyPairSync } from 'node:crypto';

import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { ApiError } from '@ecommerce/shared';

import { createApp } from '../src/app.ts';
import { AUTH_ISSUER } from '../src/auth.ts';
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

const ITEM = {
  id: ITEM_ID,
  productId: PRODUCT_ID,
  name: 'Sharp Cheddar Cheese',
  quantity: 2,
  unitPriceSnapshot: '4.99',
  lineTotal: '9.98',
};

describe('GET /cart (CART-EXT-01)', () => {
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

  it("returns a guest's existing cart without issuing a new token", async () => {
    const db = scriptedDb([{ id: CART_ID }], [ITEM, { ...ITEM, id: 'x', quantity: 1, lineTotal: '0.69' }]);

    const res = await request(app(db)).get('/cart').set('X-Cart-Session-Token', 'abc');

    expect(res.status).toBe(200);
    expect(res.headers['x-cart-session-token']).toBeUndefined();
    expect(res.body).toMatchObject({ cartId: CART_ID, subtotal: '10.67', itemCount: 3 });
    expect(db.query.mock.calls[0]?.[1]).toEqual([hashSessionToken('abc')]);
  });

  it('replaces an unknown or expired session token with a new cart and token', async () => {
    // Lookup misses, mark-expired, insert, items.
    const db = scriptedDb([], [], [{ id: CART_ID }], []);

    const res = await request(app(db)).get('/cart').set('X-Cart-Session-Token', 'stale');

    expect(res.status).toBe(200);
    expect(res.headers['x-cart-session-token']).toBeDefined();
    expect(res.headers['x-cart-session-token']).not.toBe('stale');
    expect(db.query.mock.calls[1]?.[0]).toContain("status = 'EXPIRED'");
  });

  it("returns a registered user's persistent cart", async () => {
    const db = scriptedDb([{ id: CART_ID }], [ITEM]);

    const res = await request(app(db)).get('/cart').set('Authorization', userAuth('user-7'));

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ cartId: CART_ID, items: [ITEM], subtotal: '9.98', itemCount: 2 });
    expect(res.headers['x-cart-session-token']).toBeUndefined();
    expect(db.query.mock.calls[0]?.[1]).toEqual(['user-7']);
  });

  it('creates an empty cart for a registered user who has none', async () => {
    const db = scriptedDb([], [{ id: CART_ID }], []);

    const res = await request(app(db)).get('/cart').set('Authorization', userAuth());

    expect(res.status).toBe(200);
    expect(res.body.cartId).toBe(CART_ID);
    expect(db.query.mock.calls[1]?.[0]).toContain('INSERT INTO carts (user_id)');
  });

  it("reads the cart a concurrent request created when the user's insert loses the race", async () => {
    const db = scriptedDb([], [], [{ id: CART_ID }], []);

    const res = await request(app(db)).get('/cart').set('Authorization', userAuth());

    expect(res.status).toBe(200);
    expect(res.body.cartId).toBe(CART_ID);
  });

  it('prefers the bearer token when both credentials are sent', async () => {
    const db = scriptedDb([{ id: CART_ID }], []);

    await request(app(db)).get('/cart').set('Authorization', userAuth('user-7')).set('X-Cart-Session-Token', 'abc');

    expect(db.query.mock.calls[0]?.[1]).toEqual(['user-7']);
  });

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

  it('returns 401 for every access token when JWT_SECRET is not configured', async () => {
    const res = await request(createApp(scriptedDb(), { catalog: catalogOf() }))
      .get('/cart')
      .set('Authorization', userAuth());

    expect(res.status).toBe(401);
  });

  describe('with the Auth Service public key (JWT_PUBLIC_KEY)', () => {
    const keys = () =>
      generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
    const { privateKey, publicKey } = keys();
    // Signed the way the Auth Service signs access tokens.
    const authToken = (claims: object, key = privateKey, options: jwt.SignOptions = {}) =>
      `Bearer ${jwt.sign(claims, key, { algorithm: 'RS256', issuer: AUTH_ISSUER, expiresIn: 900, ...options })}`;
    const rsaApp = (db = scriptedDb([{ id: CART_ID }], [])) =>
      createApp(db, { catalog: catalogOf(), jwtPublicKey: publicKey, jwtSecret: JWT_SECRET });

    it("accepts the Auth Service's access token and uses its sub", async () => {
      const db = scriptedDb([{ id: CART_ID }], []);

      const res = await request(rsaApp(db))
        .get('/cart')
        .set('Authorization', authToken({ sub: 'user-9', token_type: 'access' }));

      expect(res.status).toBe(200);
      expect(db.query.mock.calls[0]?.[1]).toEqual(['user-9']);
    });

    it.each([
      ['a refresh token', authToken({ sub: 'user-1', token_type: 'refresh' })],
      ['missing token_type', authToken({ sub: 'user-1' })],
      ['from another issuer', authToken({ sub: 'user-1', token_type: 'access' }, privateKey, { issuer: 'someone-else' })],
      ['signed with another key', authToken({ sub: 'user-1', token_type: 'access' }, keys().privateKey)],
      ['expired', authToken({ sub: 'user-1', token_type: 'access' }, privateKey, { expiresIn: -10 })],
      ['missing its subject', authToken({ token_type: 'access' })],
      ['HS256, even when signed with JWT_SECRET', userAuth()],
    ])('returns 401 for %s', async (_what, header) => {
      const res = await request(rsaApp()).get('/cart').set('Authorization', header);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });
  });

  it('returns 500 when the database is unreachable', async () => {
    const res = await request(app(scriptedDb())).get('/cart').set('Authorization', userAuth());

    expect(res.status).toBe(500);
  });
});

describe('POST /cart/items (CART-EXT-02)', () => {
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

  it("creates a guest's cart and issues a session token on their first add", async () => {
    const db = scriptedDb([{ id: CART_ID }], [ITEM]);

    const res = await request(app(db)).post('/cart/items').send({ productId: PRODUCT_ID, quantity: 2 });

    expect(res.status).toBe(201);
    expect(res.headers['x-cart-session-token']).toBeDefined();
  });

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

  it('returns 400 for a malformed JSON body', async () => {
    const res = await request(app(scriptedDb()))
      .post('/cart/items')
      .set('Content-Type', 'application/json')
      .send('{"productId":');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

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

  it('returns 409 INSUFFICIENT_INVENTORY when asking for more than is in stock', async () => {
    const res = await request(app(scriptedDb()))
      .post('/cart/items')
      .send({ productId: PRODUCT_ID, quantity: 41 });

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'INSUFFICIENT_INVENTORY', details: { available: 40 } });
  });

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

  it('returns 400 for an invalid quantity', async () => {
    const res = await request(app(scriptedDb())).patch(`/cart/items/${ITEM_ID}`).send({ quantity: 0 });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('returns 404 ITEM_NOT_FOUND for an item that does not exist', async () => {
    const res = await request(app(scriptedDb([])))
      .patch(`/cart/items/${ITEM_ID}`)
      .send({ quantity: 1 });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ITEM_NOT_FOUND');
  });

  it('returns 404 ITEM_NOT_FOUND for an item ID that is not a UUID, without querying', async () => {
    const res = await request(app(scriptedDb())).patch('/cart/items/42').send({ quantity: 1 });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ITEM_NOT_FOUND');
  });

  it("returns 403 FORBIDDEN for an item in someone else's cart", async () => {
    const db = scriptedDb([{ cartId: OTHER_CART_ID, productId: PRODUCT_ID }], [{ id: CART_ID }]);

    const res = await request(app(db))
      .patch(`/cart/items/${ITEM_ID}`)
      .set('Authorization', userAuth())
      .send({ quantity: 1 });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('returns 403 FORBIDDEN to a guest with no cart', async () => {
    const db = scriptedDb([{ cartId: OTHER_CART_ID, productId: PRODUCT_ID }]);

    const res = await request(app(db)).patch(`/cart/items/${ITEM_ID}`).send({ quantity: 1 });

    expect(res.status).toBe(403);
  });

  it('returns 409 INSUFFICIENT_INVENTORY for more than is in stock', async () => {
    const db = scriptedDb([{ cartId: CART_ID, productId: PRODUCT_ID }], [{ id: CART_ID }]);

    const res = await request(app(db))
      .patch(`/cart/items/${ITEM_ID}`)
      .set('Authorization', userAuth())
      .send({ quantity: 41 });

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'INSUFFICIENT_INVENTORY', details: { available: 40 } });
  });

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
  it('removes the item', async () => {
    const db = scriptedDb([{ cartId: CART_ID, productId: PRODUCT_ID }], [{ id: CART_ID }], []);

    const res = await request(app(db)).delete(`/cart/items/${ITEM_ID}`).set('Authorization', userAuth());

    expect(res.status).toBe(204);
    expect(db.query.mock.calls[2]).toEqual(['DELETE FROM cart_items WHERE id = $1', [ITEM_ID]]);
  });

  it('returns 404 ITEM_NOT_FOUND for an item that does not exist', async () => {
    const res = await request(app(scriptedDb([]))).delete(`/cart/items/${ITEM_ID}`).set('Authorization', userAuth());

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ITEM_NOT_FOUND');
  });

  it("returns 403 FORBIDDEN for an item in someone else's cart, and doesn't delete it", async () => {
    const db = scriptedDb([{ cartId: OTHER_CART_ID, productId: PRODUCT_ID }], [{ id: CART_ID }]);

    const res = await request(app(db)).delete(`/cart/items/${ITEM_ID}`).set('Authorization', userAuth());

    expect(res.status).toBe(403);
    expect(db.query).toHaveBeenCalledTimes(2);
  });
});

describe('subtotal', () => {
  it('adds line totals exactly, without floating-point error', () => {
    expect(subtotal([{ lineTotal: '0.10' }, { lineTotal: '0.20' }])).toBe('0.30');
    expect(subtotal([{ lineTotal: '1234.05' }, { lineTotal: '0.95' }])).toBe('1235.00');
    expect(subtotal([])).toBe('0.00');
  });
});
