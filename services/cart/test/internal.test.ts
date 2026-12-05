import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ApiError } from '@ecommerce/shared';

import type { ProductCatalog } from '../src/catalog.ts';
import { hashSessionToken } from '../src/identity.ts';
import {
  BANANAS,
  BANANAS_ID,
  CHEDDAR,
  INTERNAL_API_KEY,
  PRODUCT_ID,
  app,
  catalogOf,
  createTestDb,
  newUser,
  scriptedDb,
  userAuth,
} from './helpers.ts';
import type { TestDb } from './helpers.ts';

// Cart internal endpoint CART-INT-01 GET /internal/carts/current (Cart ICD
// v1.2 §5.4), run against the real cart schema in PGlite. Covers STP v1.1
// TC-CART-015 (the Cart Service's re-check) and TC-INT-008, TC-INT-009 and
// TC-INT-010 for this interface (docs/stp.md §13.3, §13.5).

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
}, 60_000);

afterAll(async () => {
  await db.pg.close();
});

const PATH = '/internal/carts/current';
const SESSION = 'X-Cart-Session-Token';
const KEY = { 'X-Internal-Key': INTERNAL_API_KEY };

/** Adds a line through CART-EXT-02 for `headers`. */
async function add(headers: Record<string, string>, productId: string, quantity: number): Promise<void> {
  const res = await request(app(db)).post('/cart/items').set(headers).send({ productId, quantity });
  expect(res.status).toBe(201);
}

async function newGuestWith(productId: string, quantity: number): Promise<string> {
  const res = await request(app(db)).post('/cart/items').send({ productId, quantity });
  expect(res.status).toBe(201);
  return String(res.headers['x-cart-session-token']);
}

async function countCarts(): Promise<number> {
  const { rows } = await db.query('SELECT count(*)::int AS n FROM carts');
  return (rows[0] as { n: number }).n;
}

// STP TC-INT-008 (SRS §3.1.4, §3.6.3): Verify internal endpoints reject a
// missing or wrong X-Internal-Key header with 401 UNAUTHORIZED and that
// CART-INT-01 also requires the customer's forwarded credential. (partial:
// Gateway routing is the Gateway's test)
describe('CART-INT-01 service-to-service authentication', () => {
  it.each([
    ['no X-Internal-Key', {}],
    ["only a client's access token", { Authorization: userAuth() }],
    ["only a guest's session token", { [SESSION]: 'abc' }],
    ['a wrong X-Internal-Key', { 'X-Internal-Key': 'not-the-key', Authorization: userAuth() }],
    ['an empty X-Internal-Key', { 'X-Internal-Key': '' }],
  ])('rejects a request with %s with 401, touching no data', async (_what, headers: Record<string, string>) => {
    const scripted = scriptedDb();

    const res = await request(app(scripted)).get(PATH).set(headers);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    expect(scripted.query).not.toHaveBeenCalled();
  });

  it('rejects an invalid forwarded access token with 401 UNAUTHORIZED', async () => {
    for (const bad of ['Bearer not-a-jwt', userAuth('user-1', { expiresInSeconds: -60 })]) {
      const res = await request(app(scriptedDb())).get(PATH).set(KEY).set('Authorization', bad);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    }
  });

  it('returns 404 CART_NOT_FOUND for the key alone, with no forwarded credential, creating nothing', async () => {
    const before = await countCarts();

    const res = await request(app(db)).get(PATH).set(KEY);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('CART_NOT_FOUND');
    expect(res.headers['x-cart-session-token']).toBeUndefined();
    expect(await countCarts()).toBe(before);
  });
});

// STP TC-INT-010 (SRS §3.1.4): Verify interfaces conform to their documented
// request and response schemas, status codes, and error codes (CART-INT-01)
describe('GET /internal/carts/current (CART-INT-01)', () => {
  it("returns a registered user's cart with full lines and subtotal, without itemCount", async () => {
    const { auth } = newUser();
    await add({ Authorization: auth }, PRODUCT_ID, 2);
    await add({ Authorization: auth }, BANANAS_ID, 3);
    const cart = await request(app(db)).get('/cart').set('Authorization', auth);

    const res = await request(app(db)).get(PATH).set(KEY).set('Authorization', auth);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      cartId: cart.body.cartId,
      status: 'ACTIVE',
      items: [
        {
          id: expect.any(String),
          productId: PRODUCT_ID,
          name: 'Sharp Cheddar Cheese',
          quantity: 2,
          unitPriceSnapshot: '4.99',
          lineTotal: '9.98',
        },
        {
          id: expect.any(String),
          productId: BANANAS_ID,
          name: 'Organic Bananas (1 lb)',
          quantity: 3,
          unitPriceSnapshot: '0.69',
          lineTotal: '2.07',
        },
      ],
      subtotal: '12.05',
    });
    expect(res.body.items).toEqual(cart.body.items);
  });

  it("returns a guest's cart by the forwarded session token, extending its life", async () => {
    const token = await newGuestWith(PRODUCT_ID, 1);
    // A minute left, so a slow runner can't let it lapse before the request.
    await db.query(`UPDATE carts SET expires_at = now() + interval '60 seconds' WHERE session_token_hash = $1`, [
      hashSessionToken(token),
    ]);

    const res = await request(app(db)).get(PATH).set(KEY).set(SESSION, token);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ACTIVE', items: [{ productId: PRODUCT_ID, quantity: 1 }], subtotal: '4.99' });
    expect(res.headers['x-cart-session-token']).toBeUndefined();
    const { rows } = await db.query(
      `SELECT extract(epoch FROM expires_at - now())::int AS left FROM carts WHERE session_token_hash = $1`,
      [hashSessionToken(token)],
    );
    expect((rows[0] as { left: number }).left).toBeGreaterThan(86_000);
  });

  it('returns an empty ACTIVE cart as 200 with no items', async () => {
    const { auth } = newUser();
    await request(app(db)).get('/cart').set('Authorization', auth);

    const res = await request(app(db)).get(PATH).set(KEY).set('Authorization', auth);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ items: [], subtotal: '0.00' });
  });

  it('returns 404 CART_NOT_FOUND, creating nothing, when no ACTIVE cart resolves', async () => {
    const lapsed = await newGuestWith(PRODUCT_ID, 1);
    await db.query(`UPDATE carts SET expires_at = now() - interval '1 second' WHERE session_token_hash = $1`, [
      hashSessionToken(lapsed),
    ]);
    const converted = newUser();
    await add({ Authorization: converted.auth }, PRODUCT_ID, 1);
    await db.query(`UPDATE carts SET status = 'CONVERTED' WHERE user_id = $1`, [converted.userId]);
    const before = await countCarts();

    for (const headers of [
      { Authorization: newUser().auth }, // a user with no cart
      { [SESSION]: 'never-issued' }, // an unrecognized guest token
      { [SESSION]: lapsed }, // a lapsed guest cart
      { Authorization: converted.auth }, // a user whose cart was converted
    ]) {
      const res = await request(app(db)).get(PATH).set(KEY).set(headers);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('CART_NOT_FOUND');
      expect(res.headers['x-cart-session-token']).toBeUndefined();
    }
    expect(await countCarts()).toBe(before);
  });

  // STP TC-CART-015 (FR-3.9): Verify that if inventory drops below a cart
  // quantity before confirmation, the pre-checkout re-check returns 409
  // INSUFFICIENT_INVENTORY listing the products (partial: the Cart Service's
  // CART-INT-01 re-check; "no payment is authorized" is Checkout's)
  it('returns 409 INSUFFICIENT_INVENTORY listing every line that exceeds current stock or left the catalog', async () => {
    const { auth } = newUser();
    await add({ Authorization: auth }, PRODUCT_ID, 5);
    await add({ Authorization: auth }, BANANAS_ID, 3);
    const catalog = catalogOf({ ...CHEDDAR, inventoryCount: 4 }, BANANAS);

    const short = await request(app(db, catalog)).get(PATH).set(KEY).set('Authorization', auth);

    expect(short.status).toBe(409);
    expect(short.body.error).toMatchObject({ code: 'INSUFFICIENT_INVENTORY', details: { productIds: [PRODUCT_ID] } });
    expect(catalog.getProduct).toHaveBeenCalledWith(PRODUCT_ID);
    expect(catalog.getProduct).toHaveBeenCalledWith(BANANAS_ID);

    // A product gone from the catalog counts as zero inventory.
    const gone = await request(app(db, catalogOf({ ...CHEDDAR, inventoryCount: 5 })))
      .get(PATH)
      .set(KEY)
      .set('Authorization', auth);
    expect(gone.status).toBe(409);
    expect(gone.body.error.details).toEqual({ productIds: [BANANAS_ID] });

    const both = await request(app(db, catalogOf())).get(PATH).set(KEY).set('Authorization', auth);
    expect(both.body.error.details.productIds).toEqual([PRODUCT_ID, BANANAS_ID]);

    // Exactly the stock on hand is enough.
    const exact = await request(app(db, catalogOf({ ...CHEDDAR, inventoryCount: 5 }, { ...BANANAS, inventoryCount: 3 })))
      .get(PATH)
      .set(KEY)
      .set('Authorization', auth);
    expect(exact.status).toBe(200);
  });

  // STP TC-INT-009 (SRS §3.6.1): Verify that when the Product Search Service is
  // unreachable, dependent requests return 502 DEPENDENCY_UNAVAILABLE and
  // change no state (CART-INT-01's re-check)
  it('returns 502 DEPENDENCY_UNAVAILABLE when the Product Search Service is down, leaving the cart', async () => {
    const { auth } = newUser();
    await add({ Authorization: auth }, PRODUCT_ID, 2);
    const down: ProductCatalog = {
      getProduct: async () => {
        throw new ApiError('DEPENDENCY_UNAVAILABLE', 'down');
      },
    };

    const res = await request(app(db, down)).get(PATH).set(KEY).set('Authorization', auth);

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
    const cart = await request(app(db)).get('/cart').set('Authorization', auth);
    expect(cart.body).toMatchObject({ status: 'ACTIVE', itemCount: 2 });
  });

  // The pre-v1.2 routes are gone: CART-INT-02 is Checkout's direct write, and
  // carts are never addressed by id (Cart ICD §5.4, §9.2).
  it.each([
    ['get', '/internal/carts/00000000-0000-4000-c000-000000000001'],
    ['post', '/internal/carts/00000000-0000-4000-c000-000000000001/clear'],
  ] as const)('answers %s %s with 404 RESOURCE_NOT_FOUND', async (method, path) => {
    const res = await request(app(scriptedDb()))[method](path).set(KEY);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('RESOURCE_NOT_FOUND');
  });
});
