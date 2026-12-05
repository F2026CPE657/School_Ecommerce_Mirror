import { createHmac } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@ecommerce/shared';
import { generateTestKeyPair } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';
import { subtotal } from '../src/carts.ts';
import type { ProductCatalog } from '../src/catalog.ts';
import { hashSessionToken } from '../src/identity.ts';
import {
  BANANAS,
  BANANAS_ID,
  CHEDDAR,
  PRODUCT_ID,
  app,
  catalogOf,
  createTestDb,
  failingOn,
  newUser,
  scriptedDb,
  transactional,
  userAuth,
} from './helpers.ts';
import type { TestDb } from './helpers.ts';

/** An otherwise valid access token signed HS256 with a shared secret (rejected: RS256 only). */
function hs256Token(): string {
  const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    sub: '6f1c2b9e-3d4a-4f5b-8c7d-9e0f1a2b3c4d',
    email: 'a@example.com',
    email_verified: true,
    token_type: 'access',
    iss: 'freshcart-auth-service',
    iat: now,
    exp: now + 600,
  })}`;
  return `${body}.${createHmac('sha256', 'dev-jwt-secret').update(body).digest('base64url')}`;
}

// Cart external endpoints CART-EXT-01..04 (Cart ICD v1.2 §4, §5.1), run
// against the real cart schema in PGlite. Covers STP v1.1 §13.3 Shopping Cart
// TC-CART-001..008, 011, 012, plus TC-REL-001 and partial TC-INT-005,
// TC-INT-006, TC-INT-009, TC-SEC-006 and TC-SEC-008 (docs/stp.md §13.3,
// §13.5, §13.8, §13.9). The guest-cart merge (TC-CART-009/010) is in
// merge.test.ts.

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
}, 60_000);

afterAll(async () => {
  await db.pg.close();
});

const SESSION = 'X-Cart-Session-Token';
const UNKNOWN_ITEM = '00000000-0000-4000-d000-000000000099';

/** A cart whose product, if any, is in the catalog with `inventoryCount`. */
function withStock(inventoryCount: number): ProductCatalog {
  return catalogOf({ ...CHEDDAR, inventoryCount }, BANANAS);
}

async function countCarts(): Promise<number> {
  const { rows } = await db.query('SELECT count(*)::int AS n FROM carts');
  return (rows[0] as { n: number }).n;
}

async function guestCartRow(token: string) {
  const { rows } = await db.query(
    `SELECT id, status, expires_at, extract(epoch FROM expires_at - now())::int AS "secondsLeft"
     FROM carts WHERE session_token_hash = $1`,
    [hashSessionToken(token)],
  );
  return rows[0] as { id: string; status: string; secondsLeft: number } | undefined;
}

/** A new guest: GET /cart with no credentials, returning the issued token. */
async function newGuest(server = app(db)): Promise<string> {
  const res = await request(server).get('/cart');
  return String(res.headers['x-cart-session-token']);
}

/** Adds `quantity` of a product for `headers`, expecting success; returns the line's item id. */
async function addLine(headers: Record<string, string>, productId = PRODUCT_ID, quantity = 2): Promise<string> {
  const res = await request(app(db)).post('/cart/items').set(headers).send({ productId, quantity });
  expect(res.status).toBe(201);
  return (res.body.items as { id: string; productId: string }[]).find((i) => i.productId === productId)!.id;
}

describe('GET /cart (CART-EXT-01)', () => {
  // STP TC-CART-011 (FR-3.6): Verify a first guest request without a session
  // token receives a new token in the X-Cart-Session-Token response header,
  // that resending it returns the same cart, and that the token never appears
  // in a URL or body.
  //
  // STP TC-SEC-008 (SRS §3.6.3): Verify the guest session token is generated
  // with cryptographically strong randomness and is never placed in a URL
  // (partial: 256-bit CSPRNG token, header only, only its SHA-256 hash stored;
  // log output is not asserted)
  it('creates a guest cart and issues a session token on a first-ever request, then returns the same cart', async () => {
    const first = await request(app(db)).get('/cart');

    expect(first.status).toBe(200);
    expect(first.body).toEqual({ cartId: expect.any(String), status: 'ACTIVE', items: [], subtotal: '0.00', itemCount: 0 });
    const token = String(first.headers['x-cart-session-token']);
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(JSON.stringify(first.body)).not.toContain(token);
    const row = await guestCartRow(token);
    expect(row?.id).toBe(first.body.cartId);
    const { rows } = await db.query('SELECT * FROM carts WHERE id = $1', [first.body.cartId]);
    expect(JSON.stringify(rows)).not.toContain(token);

    const again = await request(app(db)).get('/cart').set(SESSION, token);

    expect(again.status).toBe(200);
    expect(again.body.cartId).toBe(first.body.cartId);
    expect(again.headers['x-cart-session-token']).toBeUndefined();
  });

  // STP TC-CART-012 (FR-3.6): Verify a guest cart unused for
  // GUEST_CART_TTL_SECONDS is marked EXPIRED and that an unrecognized token
  // results in a new, empty guest cart.
  it('marks a lapsed guest cart EXPIRED and issues a new, empty cart and token', async () => {
    const token = await newGuest();
    await addLine({ [SESSION]: token });
    const old = await guestCartRow(token);
    await db.query(`UPDATE carts SET expires_at = now() - interval '1 second' WHERE id = $1`, [old!.id]);

    const res = await request(app(db)).get('/cart').set(SESSION, token);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ items: [], itemCount: 0 });
    expect(res.body.cartId).not.toBe(old!.id);
    expect(res.headers['x-cart-session-token']).toBeDefined();
    expect(res.headers['x-cart-session-token']).not.toBe(token);
    expect((await guestCartRow(token))?.status).toBe('EXPIRED');
  });

  // STP TC-CART-012 (FR-3.6): Verify an unrecognized token results in a new,
  // empty guest cart.
  it('gives an unrecognized session token a new, empty cart and token', async () => {
    const res = await request(app(db)).get('/cart').set(SESSION, 'never-issued');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ items: [], itemCount: 0 });
    expect(res.headers['x-cart-session-token']).toMatch(/^[\w-]{43}$/);
  });

  // STP TC-CART-012 (FR-3.6): Verify a guest cart persists until unused for
  // GUEST_CART_TTL_SECONDS (partial: expires_at is set from the configured
  // GUEST_CART_TTL_SECONDS and pushed forward on every use)
  it('keeps a guest cart for GUEST_CART_TTL_SECONDS after its last use', async () => {
    const server = app(db, undefined, { guestCartTtlSeconds: 3_600 });
    const token = await newGuest(server);
    expect((await guestCartRow(token))?.secondsLeft).toBeGreaterThan(3_590);

    // Nearly lapsed (a minute left, so a slow runner can't let it lapse before
    // the request); using it starts the window again.
    await db.query(`UPDATE carts SET expires_at = now() + interval '60 seconds' WHERE session_token_hash = $1`, [
      hashSessionToken(token),
    ]);
    const res = await request(server).get('/cart').set(SESSION, token);

    expect(res.headers['x-cart-session-token']).toBeUndefined();
    expect((await guestCartRow(token))?.secondsLeft).toBeGreaterThan(3_590);
  });

  // GUEST_CART_TTL_SECONDS defaults to 86,400 (Cart ICD §4). Not an STP v1.1
  // test case.
  it('defaults GUEST_CART_TTL_SECONDS to one day', async () => {
    const token = await newGuest();
    const left = (await guestCartRow(token))!.secondsLeft;

    expect(left).toBeGreaterThan(86_390);
    expect(left).toBeLessThanOrEqual(86_400);
  });

  // STP TC-CART-008 (FR-3.5): Verify an authenticated user's cart persists
  // across sessions and devices (a second client logged in as the same user
  // sees the same cart).
  it("returns a registered user's persistent cart to every session", async () => {
    const { userId } = newUser();
    // Two logins: two different access tokens for the same user.
    const laptop = userAuth(userId);
    const phone = userAuth(userId);
    expect(phone).not.toBe(laptop);
    await addLine({ Authorization: laptop });

    const res = await request(app(db)).get('/cart').set('Authorization', phone);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ACTIVE',
      items: [{ productId: PRODUCT_ID, name: 'Sharp Cheddar Cheese', quantity: 2, unitPriceSnapshot: '4.99', lineTotal: '9.98' }],
      subtotal: '9.98',
      itemCount: 2,
    });
    expect(res.headers['x-cart-session-token']).toBeUndefined();
    const { rows } = await db.query(`SELECT id FROM carts WHERE user_id = $1`, [userId]);
    expect(rows).toEqual([{ id: res.body.cartId }]);
  });

  // Creates a cart on first use by a registered user. Not an STP v1.1 test case.
  it('creates an empty cart for a registered user who has none', async () => {
    const { auth, userId } = newUser();

    const res = await request(app(db)).get('/cart').set('Authorization', auth);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ cartId: expect.any(String), status: 'ACTIVE', items: [], subtotal: '0.00', itemCount: 0 });
    const { rows } = await db.query(`SELECT id, session_token_hash, expires_at FROM carts WHERE user_id = $1`, [userId]);
    expect(rows).toEqual([{ id: res.body.cartId, session_token_hash: null, expires_at: null }]);
  });

  // STP TC-INT-005 (SRS §3.1.3 JWT Library): Verify each service verifies
  // tokens locally with the shared RS256 verifier and the Auth public key,
  // without calling Auth, and rejects bad signatures, expired tokens, a foreign
  // signing key, a non-RS256 or wrong-issuer token, and a refresh token used as
  // an access token, with the 401 codes of SDD §5.4. (partial: the Cart
  // Service's use of the shared verifier; no database access on rejection)
  it.each([
    ['malformed', 'Bearer not-a-jwt'],
    ['expired', userAuth('user-1', { expiresInSeconds: -60 })],
    ['missing its subject', userAuth('')],
    ['signed with a foreign key', userAuth('user-1', { privateKey: generateTestKeyPair().privateKey })],
    ['from another issuer', userAuth('user-1', { claims: { iss: 'someone-else' } })],
    ['a refresh token', userAuth('user-1', { claims: { token_type: 'refresh' } })],
    ['missing token_type', userAuth('user-1', { claims: { token_type: undefined } })],
    ['HS256 with a shared secret (no HS256 fallback)', `Bearer ${hs256Token()}`],
    ['not a bearer token', 'Basic dXNlcjpwYXNz'],
  ])('returns 401 UNAUTHORIZED for an access token that is %s', async (_what, header) => {
    const scripted = scriptedDb();

    for (const req of [
      request(app(scripted)).get('/cart'),
      request(app(scripted)).post('/cart/items').send({ productId: PRODUCT_ID, quantity: 1 }),
      request(app(scripted)).patch(`/cart/items/${UNKNOWN_ITEM}`).send({ quantity: 1 }),
      request(app(scripted)).delete(`/cart/items/${UNKNOWN_ITEM}`),
    ]) {
      const res = await req.set('Authorization', header).set(SESSION, 'guest-token');

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    }
    expect(scripted.query).not.toHaveBeenCalled();
  });

  // Tokens are verified with the configured public key only. Not an STP v1.1
  // test case.
  it('returns 401 for a token signed by a key pair other than the configured one', async () => {
    const res = await request(
      createApp(scriptedDb(), { catalog: catalogOf(), jwtPublicKey: generateTestKeyPair().publicKey, internalApiKey: 'k' }),
    )
      .get('/cart')
      .set('Authorization', userAuth());

    expect(res.status).toBe(401);
  });

  // STP TC-INT-006 (SRS §3.1.3, §3.4): Verify that after a transient
  // connectivity loss requests return 503 SERVICE_UNAVAILABLE with no partial
  // writes until reconnection. (partial: a request with the database
  // unreachable returns the 503 envelope)
  it('returns 503 SERVICE_UNAVAILABLE when the database is unreachable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const down = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });

    const res = await request(app(transactional({ query: vi.fn().mockRejectedValue(down) })))
      .get('/cart')
      .set('Authorization', userAuth());

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      error: { code: 'SERVICE_UNAVAILABLE', message: 'Service temporarily unavailable.', details: {} },
    });
  });

  // STP TC-REL-001 (SRS §3.6.1): Verify invalid input and internal errors
  // return the structured error envelope without stack traces, database error
  // text, or raw gateway responses.
  it('returns 500 INTERNAL_ERROR without the error text for an unexpected database error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await request(app(scriptedDb())).get('/cart').set('Authorization', userAuth());

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.', details: {} } });
  });
});

describe('POST /cart/items (CART-EXT-02)', () => {
  // STP TC-CART-001 (FR-3.1): Verify a product can be added in a specified
  // quantity and that its current price is captured as the line's
  // unit_price_snapshot (201).
  it('adds a product with its current price and name snapshotted, returning the full cart', async () => {
    const { auth } = newUser();
    const catalog = catalogOf(CHEDDAR);

    const res = await request(app(db, catalog))
      .post('/cart/items')
      .set('Authorization', auth)
      .send({ productId: PRODUCT_ID, quantity: 2 });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      cartId: expect.any(String),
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
      ],
      subtotal: '9.98',
      itemCount: 2,
    });
    expect(catalog.getProduct).toHaveBeenCalledWith(PRODUCT_ID);
    const { rows } = await db.query(
      `SELECT product_name_snapshot, unit_price_snapshot::text AS price FROM cart_items WHERE cart_id = $1`,
      [res.body.cartId],
    );
    expect(rows).toEqual([{ product_name_snapshot: 'Sharp Cheddar Cheese', price: '4.99' }]);
  });

  // STP TC-CART-002 (FR-3.1): Verify adding a product already in the cart
  // increments its quantity instead of creating a second line.
  it('increments the quantity of a product already in the cart', async () => {
    const { auth } = newUser();
    const itemId = await addLine({ Authorization: auth }, PRODUCT_ID, 2);

    const res = await request(app(db)).post('/cart/items').set('Authorization', auth).send({ productId: PRODUCT_ID, quantity: 3 });

    expect(res.status).toBe(201);
    expect(res.body.items).toEqual([expect.objectContaining({ id: itemId, quantity: 5, lineTotal: '24.95' })]);
    expect(res.body).toMatchObject({ subtotal: '24.95', itemCount: 5 });
  });

  // STP TC-CART-011 (FR-3.6): Verify a first guest request without a session
  // token receives a new token in the X-Cart-Session-Token response header
  // (first add issues the header, and the cart holds the item)
  it("creates a guest's cart and issues a session token on their first add", async () => {
    const res = await request(app(db)).post('/cart/items').send({ productId: PRODUCT_ID, quantity: 2 });

    expect(res.status).toBe(201);
    const token = String(res.headers['x-cart-session-token']);
    expect((await guestCartRow(token))?.id).toBe(res.body.cartId);
    expect(res.body).toMatchObject({ itemCount: 2, subtotal: '9.98' });
  });

  // STP TC-CART-003 (FR-3.1): Verify a quantity below 1 returns 400 (and the
  // other request-body validation rules of CART-EXT-02)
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
  // PRODUCT_NOT_FOUND and a quantity above inventory returns 409
  // INSUFFICIENT_INVENTORY.
  it.each([
    ['an unknown product', catalogOf(), 1, 404, 'PRODUCT_NOT_FOUND'],
    ['more than is in stock', withStock(40), 41, 409, 'INSUFFICIENT_INVENTORY'],
    ['an out-of-stock product', withStock(0), 1, 409, 'INSUFFICIENT_INVENTORY'],
  ])('rejects %s without creating a cart or issuing a token', async (_what, catalog, quantity, status, code) => {
    const before = await countCarts();

    const res = await request(app(db, catalog)).post('/cart/items').send({ productId: PRODUCT_ID, quantity });

    expect(res.status).toBe(status);
    expect(res.body.error.code).toBe(code);
    expect(res.headers['x-cart-session-token']).toBeUndefined();
    expect(await countCarts()).toBe(before);
  });

  // STP TC-CART-003 (FR-3.1): Verify a quantity above inventory returns 409
  // INSUFFICIENT_INVENTORY (an increment of an existing line past the stock)
  it('returns 409 when adding to an existing line would exceed the stock, leaving the line unchanged', async () => {
    const token = await newGuest();
    await addLine({ [SESSION]: token }, PRODUCT_ID, 30);

    const res = await request(app(db)).post('/cart/items').set(SESSION, token).send({ productId: PRODUCT_ID, quantity: 11 });

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'INSUFFICIENT_INVENTORY', details: { available: 40 } });
    const cart = await request(app(db)).get('/cart').set(SESSION, token);
    expect(cart.body.items).toEqual([expect.objectContaining({ quantity: 30 })]);
  });

  // A failed add leaves no cart and no token behind: the new cart and its line
  // commit together (Cart ICD §8.1; SRS §3.6.1). Not an STP v1.1 test case.
  it('rolls back a new guest cart when writing its line fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = await countCarts();

    const res = await request(app(failingOn(db, 'INSERT INTO cart_items')))
      .post('/cart/items')
      .send({ productId: PRODUCT_ID, quantity: 1 });

    expect(res.status).toBe(500);
    expect(res.headers['x-cart-session-token']).toBeUndefined();
    expect(await countCarts()).toBe(before);
  });

  // STP TC-INT-009 (SRS §3.6.1): Verify that when the Product Search Service is
  // unreachable, dependent requests return 502 DEPENDENCY_UNAVAILABLE and
  // change no state (add-to-cart)
  it('returns 502 DEPENDENCY_UNAVAILABLE when the Product Search Service is down, changing nothing', async () => {
    const catalog = {
      getProduct: async () => {
        throw new ApiError('DEPENDENCY_UNAVAILABLE', 'down');
      },
    };
    const token = await newGuest();
    const before = await countCarts();

    for (const headers of [{}, { [SESSION]: token }]) {
      const res = await request(app(db, catalog)).post('/cart/items').set(headers).send({ productId: PRODUCT_ID, quantity: 1 });

      expect(res.status).toBe(502);
      expect(res.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
      expect(res.headers['x-cart-session-token']).toBeUndefined();
    }
    expect(await countCarts()).toBe(before);
    const cart = await request(app(db)).get('/cart').set(SESSION, token);
    expect(cart.body.items).toEqual([]);
  });
});

describe('PATCH /cart/items/{itemId} (CART-EXT-03)', () => {
  // STP TC-CART-006 (FR-3.3): Verify quantity can be increased and decreased,
  // that a quantity equal to inventory is accepted, that inventory + 1
  // returns 409, and that 0 returns 400.
  it('increases and decreases the quantity within the available stock', async () => {
    const { auth } = newUser();
    const itemId = await addLine({ Authorization: auth }, PRODUCT_ID, 2);
    const patch = (quantity: number) =>
      request(app(db, withStock(40))).patch(`/cart/items/${itemId}`).set('Authorization', auth).send({ quantity });

    const up = await patch(5);
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({
      status: 'ACTIVE',
      items: [{ id: itemId, quantity: 5, unitPriceSnapshot: '4.99', lineTotal: '24.95' }],
      subtotal: '24.95',
      itemCount: 5,
    });

    const down = await patch(1);
    expect(down.status).toBe(200);
    expect(down.body).toMatchObject({ items: [{ quantity: 1 }], subtotal: '4.99', itemCount: 1 });

    const all = await patch(40);
    expect(all.status).toBe(200);
    expect(all.body.itemCount).toBe(40);

    const tooMany = await patch(41);
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error).toMatchObject({ code: 'INSUFFICIENT_INVENTORY', details: { available: 40 } });

    const zero = await patch(0);
    expect(zero.status).toBe(400);
    expect(zero.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'quantity' } });

    const cart = await request(app(db)).get('/cart').set('Authorization', auth);
    expect(cart.body.items).toEqual([expect.objectContaining({ quantity: 40 })]);
  });

  // STP TC-CART-007 (FR-3.4): Verify line totals and the cart subtotal are
  // recalculated on every add, adjust, and remove, and that a later catalog
  // price change does not alter an existing line's snapshot price.
  it('recalculates totals on add, adjust, and remove, keeping the snapshot price', async () => {
    const { auth } = newUser();
    const repriced = catalogOf({ ...CHEDDAR, price: '9.99' }, BANANAS);

    const added = await request(app(db)).post('/cart/items').set('Authorization', auth).send({ productId: PRODUCT_ID, quantity: 2 });
    expect(added.body).toMatchObject({ subtotal: '9.98', itemCount: 2 });
    const cheddarId = added.body.items[0].id as string;

    const more = await request(app(db, repriced))
      .post('/cart/items')
      .set('Authorization', auth)
      .send({ productId: BANANAS_ID, quantity: 3 });
    expect(more.body).toMatchObject({ subtotal: '12.05', itemCount: 5 });

    const adjusted = await request(app(db, repriced)).patch(`/cart/items/${cheddarId}`).set('Authorization', auth).send({ quantity: 4 });
    expect(adjusted.body.items[0]).toMatchObject({ unitPriceSnapshot: '4.99', lineTotal: '19.96' });
    expect(adjusted.body).toMatchObject({ subtotal: '22.03', itemCount: 7 });

    const removed = await request(app(db)).delete(`/cart/items/${cheddarId}`).set('Authorization', auth);
    expect(removed.body).toMatchObject({ subtotal: '2.07', itemCount: 3 });
  });

  // STP TC-CART-005 (FR-3.2, FR-3.3): Verify PATCH of an item that is not in
  // the caller's cart (another cart's item, or a nonexistent id) returns the
  // same 403 FORBIDDEN response.
  //
  // STP TC-SEC-006 (SRS §3.6.3): Verify a user cannot access another user's
  // cart (partial: PATCH of another cart's item is refused and unchanged)
  it("returns the same 403 FORBIDDEN for another cart's item, a nonexistent item, and a malformed id", async () => {
    const alice = newUser();
    const aliceItem = await addLine({ Authorization: alice.auth }, PRODUCT_ID, 2);
    const bob = newUser();
    await addLine({ Authorization: bob.auth }, BANANAS_ID, 1);

    const bodies = [];
    for (const itemId of [aliceItem, UNKNOWN_ITEM, '42']) {
      const res = await request(app(db)).patch(`/cart/items/${itemId}`).set('Authorization', bob.auth).send({ quantity: 1 });
      expect(res.status).toBe(403);
      bodies.push(res.body);
    }
    expect(bodies[0].error.code).toBe('FORBIDDEN');
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[2]).toEqual(bodies[0]);

    const cart = await request(app(db)).get('/cart').set('Authorization', alice.auth);
    expect(cart.body.items).toEqual([expect.objectContaining({ id: aliceItem, quantity: 2 })]);
  });

  // STP TC-CART-005 (FR-3.2, FR-3.3): Verify PATCH of an item that is not in
  // the caller's cart returns 403 FORBIDDEN (a guest with no cart yet: the
  // acting cart is created per Cart ICD §4 and its token returned with the 403)
  it('returns 403 FORBIDDEN to a guest with no cart, issuing their new token', async () => {
    const res = await request(app(db)).patch(`/cart/items/${UNKNOWN_ITEM}`).send({ quantity: 1 });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(res.headers['x-cart-session-token']).toMatch(/^[\w-]{43}$/);
  });

  // Cart ICD CART-EXT-03: a product gone from the catalog is 404
  // PRODUCT_NOT_FOUND. Not an STP v1.1 test case.
  it('returns 404 PRODUCT_NOT_FOUND for a product that has left the catalog, leaving the line unchanged', async () => {
    const { auth } = newUser();
    const itemId = await addLine({ Authorization: auth }, PRODUCT_ID, 2);

    const res = await request(app(db, catalogOf())).patch(`/cart/items/${itemId}`).set('Authorization', auth).send({ quantity: 1 });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('PRODUCT_NOT_FOUND');
    const cart = await request(app(db)).get('/cart').set('Authorization', auth);
    expect(cart.body.items).toEqual([expect.objectContaining({ quantity: 2 })]);
  });

  // STP TC-INT-009 (SRS §3.6.1): Verify that when the Product Search Service is
  // unreachable, dependent requests return 502 DEPENDENCY_UNAVAILABLE and
  // change no state (quantity adjustment)
  it('returns 502 DEPENDENCY_UNAVAILABLE when the Product Search Service is down, leaving the quantity', async () => {
    const { auth } = newUser();
    const itemId = await addLine({ Authorization: auth }, PRODUCT_ID, 2);
    const down = {
      getProduct: async () => {
        throw new ApiError('DEPENDENCY_UNAVAILABLE', 'down');
      },
    };

    const res = await request(app(db, down)).patch(`/cart/items/${itemId}`).set('Authorization', auth).send({ quantity: 5 });

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
    const cart = await request(app(db)).get('/cart').set('Authorization', auth);
    expect(cart.body.items).toEqual([expect.objectContaining({ quantity: 2 })]);
  });

  // STP TC-CART-005 (FR-3.2, FR-3.3): Verify PATCH of an item that is not in
  // the caller's cart returns 403 FORBIDDEN (an item removed by a concurrent
  // request after it was looked up)
  it('returns 403 FORBIDDEN when the item is removed while its stock is being checked', async () => {
    const { auth } = newUser();
    const itemId = await addLine({ Authorization: auth }, PRODUCT_ID, 2);
    const racing: ProductCatalog = {
      getProduct: async () => {
        await db.query('DELETE FROM cart_items WHERE id = $1', [itemId]);
        return CHEDDAR;
      },
    };

    const res = await request(app(db, racing)).patch(`/cart/items/${itemId}`).set('Authorization', auth).send({ quantity: 3 });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });
});

describe('DELETE /cart/items/{itemId} (CART-EXT-04)', () => {
  // STP TC-CART-004 (FR-3.2): Verify a product can be removed entirely from the
  // cart regardless of its quantity (200, updated cart).
  it('removes the item whatever its quantity and returns the updated cart', async () => {
    const token = await newGuest();
    const cheddar = await addLine({ [SESSION]: token }, PRODUCT_ID, 5);
    await addLine({ [SESSION]: token }, BANANAS_ID, 1);

    const res = await request(app(db)).delete(`/cart/items/${cheddar}`).set(SESSION, token);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      cartId: (await guestCartRow(token))!.id,
      status: 'ACTIVE',
      items: [expect.objectContaining({ productId: BANANAS_ID, quantity: 1 })],
      subtotal: '0.69',
      itemCount: 1,
    });
    expect(res.headers['x-cart-session-token']).toBeUndefined();
  });

  // STP TC-CART-005 (FR-3.2, FR-3.3): Verify DELETE of an item that is not in
  // the caller's cart (another cart's item, or a nonexistent id) returns the
  // same 403 FORBIDDEN response.
  //
  // STP TC-SEC-006 (SRS §3.6.3): Verify a user cannot access another user's
  // cart (partial: DELETE of another cart's item is refused and nothing is
  // deleted)
  it("returns the same 403 FORBIDDEN for another cart's item, a nonexistent item, a malformed id, and a removed item", async () => {
    const alice = newUser();
    const aliceItem = await addLine({ Authorization: alice.auth }, PRODUCT_ID, 2);
    const bob = newUser();
    const bobItem = await addLine({ Authorization: bob.auth }, BANANAS_ID, 1);
    expect((await request(app(db)).delete(`/cart/items/${bobItem}`).set('Authorization', bob.auth)).status).toBe(200);

    const bodies = [];
    for (const itemId of [aliceItem, UNKNOWN_ITEM, 'not-a-uuid', bobItem]) {
      const res = await request(app(db)).delete(`/cart/items/${itemId}`).set('Authorization', bob.auth);
      expect(res.status).toBe(403);
      bodies.push(res.body);
    }
    expect(bodies[0].error.code).toBe('FORBIDDEN');
    for (const body of bodies) expect(body).toEqual(bodies[0]);

    const cart = await request(app(db)).get('/cart').set('Authorization', alice.auth);
    expect(cart.body.items).toEqual([expect.objectContaining({ id: aliceItem })]);
  });
});

// STP TC-CART-007 (FR-3.4): Verify line totals and the cart subtotal are
// recalculated (partial: subtotal arithmetic is exact decimal)
describe('subtotal', () => {
  it('adds line totals exactly, without floating-point error', () => {
    expect(subtotal([{ lineTotal: '0.10' }, { lineTotal: '0.20' }])).toBe('0.30');
    expect(subtotal([{ lineTotal: '1234.05' }, { lineTotal: '0.95' }])).toBe('1235.00');
    expect(subtotal([])).toBe('0.00');
  });
});
