import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ApiError } from '@ecommerce/shared';

import type { CatalogProduct, ProductCatalog } from '../src/catalog.ts';
import { hashSessionToken } from '../src/identity.ts';
import { mergeGuestCart } from '../src/merge.ts';
import { INTERNAL_API_KEY, app, createTestDb, newUser } from './helpers.ts';
import type { TestDb } from './helpers.ts';

// Guest-cart merge at login (Cart ICD v1.2 §4.1, Table 6-1 `merge`; SRS
// FR-3.12), run against the real cart schema in PGlite on every route that
// resolves a cart: CART-EXT-01..04 and CART-INT-01. Covers STP v1.1
// TC-CART-009 and TC-CART-010 (docs/stp.md §13.3).

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
}, 60_000);

afterAll(async () => {
  await db.pg.close();
});

const SESSION = 'X-Cart-Session-Token';
const KEY = { 'X-Internal-Key': INTERNAL_API_KEY };

const A = '00000000-0000-4000-b000-00000000000a';
const B = '00000000-0000-4000-b000-00000000000b';
const C = '00000000-0000-4000-b000-00000000000c';

/** A catalog whose products can be changed between requests. */
function mutableCatalog(...initial: CatalogProduct[]): ProductCatalog & { products: Map<string, CatalogProduct> } {
  const products = new Map(initial.map((p) => [p.id, p]));
  return { products, getProduct: async (id: string) => products.get(id) ?? null };
}

function product(id: string, name: string, price: string, inventoryCount = 100): CatalogProduct {
  return { id, name, price, inventoryCount };
}

const down: ProductCatalog = {
  getProduct: async () => {
    throw new ApiError('DEPENDENCY_UNAVAILABLE', 'down');
  },
};

/** Adds lines one request at a time (so they keep this order) and returns the guest's token. */
async function guestWith(catalog: ProductCatalog, ...lines: [string, number][]): Promise<string> {
  let token: string | undefined;
  for (const [productId, quantity] of lines) {
    const res = await request(app(db, catalog))
      .post('/cart/items')
      .set(token ? { [SESSION]: token } : {})
      .send({ productId, quantity });
    expect(res.status).toBe(201);
    token ??= String(res.headers['x-cart-session-token']);
  }
  if (!token) token = String((await request(app(db, catalog)).get('/cart')).headers['x-cart-session-token']);
  return token;
}

async function userWith(catalog: ProductCatalog, ...lines: [string, number][]): Promise<{ auth: string; userId: string }> {
  const user = newUser();
  for (const [productId, quantity] of lines) {
    const res = await request(app(db, catalog)).post('/cart/items').set('Authorization', user.auth).send({ productId, quantity });
    expect(res.status).toBe(201);
  }
  return user;
}

async function guestCart(token: string) {
  const { rows } = await db.query(
    `SELECT c.id, c.status, (SELECT count(*)::int FROM cart_items i WHERE i.cart_id = c.id) AS lines
     FROM carts c WHERE session_token_hash = $1`,
    [hashSessionToken(token)],
  );
  return rows[0] as { id: string; status: string; lines: number };
}

/** The user's ACTIVE cart lines as {productId: [quantity, price]}. */
async function userLines(userId: string): Promise<Record<string, [number, string]>> {
  const { rows } = await db.query(
    `SELECT i.product_id, i.quantity, i.unit_price_snapshot::text AS price
     FROM cart_items i JOIN carts c ON c.id = i.cart_id WHERE c.user_id = $1 AND c.status = 'ACTIVE'`,
    [userId],
  );
  return Object.fromEntries(
    (rows as { product_id: string; quantity: number; price: string }[]).map((r) => [r.product_id, [r.quantity, r.price]]),
  );
}

/** Every carts and cart_items row, for "nothing changed" checks. */
async function snapshot() {
  const carts = await db.query('SELECT id, status, user_id, expires_at, updated_at FROM carts ORDER BY id');
  const items = await db.query('SELECT * FROM cart_items ORDER BY id');
  return { carts: carts.rows, items: items.rows };
}

describe('guest-cart merge (Cart ICD §4.1)', () => {
  // STP TC-CART-009 (FR-3.12): Guest-cart merge (Cart ICD §4.1): guest cart
  // A×3, B×1, C×2; user cart A×2; inventory A = 4, B = 0, C = 10. After login
  // with both tokens: A = 4, B absent, C = 2; merge.adjustedProductIds =
  // [A, B]; guest cart MERGED; a repeated request returns no merge object.
  it('merges the worked example, capping at inventory, and does not merge twice', async () => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00'), product(B, 'Bread', '2.50'), product(C, 'Carrots', '0.75'));
    const { auth, userId } = await userWith(catalog, [A, 2]);
    // The guest saw newer prices than the user's snapshot of A.
    catalog.products.set(A, product(A, 'Apples', '1.20'));
    const token = await guestWith(catalog, [A, 3], [B, 1], [C, 2]);
    // Inventory at login, and C's price has moved on since the guest added it.
    catalog.products.set(A, product(A, 'Apples', '1.30', 4));
    catalog.products.set(B, product(B, 'Bread', '2.50', 0));
    catalog.products.set(C, product(C, 'Carrots', '0.99', 10));

    const res = await request(app(db, catalog)).get('/cart').set('Authorization', auth).set(SESSION, token);

    expect(res.status).toBe(200);
    expect(res.body.merge).toEqual({ merged: true, adjustedProductIds: [A, B] });
    expect(res.body).toMatchObject({ status: 'ACTIVE', itemCount: 6, subtotal: '5.50' });
    expect(res.headers['x-cart-session-token']).toBeUndefined();
    // A keeps the user's snapshot; C carries the guest's.
    expect(await userLines(userId)).toEqual({ [A]: [4, '1.00'], [C]: [2, '0.75'] });
    expect(await guestCart(token)).toMatchObject({ status: 'MERGED', lines: 0 });

    const again = await request(app(db, catalog)).get('/cart').set('Authorization', auth).set(SESSION, token);

    expect(again.status).toBe(200);
    expect(again.body).not.toHaveProperty('merge');
    expect(again.body.cartId).toBe(res.body.cartId);
    expect(await userLines(userId)).toEqual({ [A]: [4, '1.00'], [C]: [2, '0.75'] });
  });

  // STP TC-CART-010 (FR-3.12): Verify that if the Product Search Service is
  // unreachable during a guest-cart merge, the request returns 502
  // DEPENDENCY_UNAVAILABLE, both carts are unchanged, and the merge succeeds
  // on retry.
  it('returns 502 and changes neither cart when the Product Search Service is down, then merges on retry', async () => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00'), product(C, 'Carrots', '0.75'));
    const { auth, userId } = await userWith(catalog, [A, 1]);
    const token = await guestWith(catalog, [A, 2], [C, 1]);
    const before = await snapshot();

    const res = await request(app(db, down)).get('/cart').set('Authorization', auth).set(SESSION, token);

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
    expect(await snapshot()).toEqual(before);

    const retry = await request(app(db, catalog)).get('/cart').set('Authorization', auth).set(SESSION, token);

    expect(retry.status).toBe(200);
    expect(retry.body.merge).toEqual({ merged: true, adjustedProductIds: [] });
    expect(await userLines(userId)).toEqual({ [A]: [3, '1.00'], [C]: [1, '0.75'] });
  });

  // STP TC-CART-010 (FR-3.12): both carts unchanged when the merge fails
  // (partial: failure inside the merge transaction, after PCAT-INT-01
  // answered, rolls back too)
  it('rolls back the whole merge when a write fails', async () => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00'));
    const { auth } = await userWith(catalog, [A, 1]);
    const token = await guestWith(catalog, [A, 2]);
    const before = await snapshot();
    const failing: TestDb = {
      ...db,
      connect: async () => {
        const client = await db.connect();
        return {
          ...client,
          query: async (text: string, values?: unknown[]) => {
            if (text.includes("status = 'MERGED'")) throw new Error('boom');
            return client.query(text, values);
          },
        };
      },
    };

    const res = await request(app(failing, catalog)).get('/cart').set('Authorization', auth).set(SESSION, token);

    expect(res.status).toBe(500);
    expect(await snapshot()).toEqual(before);
  });
});

describe('guest-cart merge on every cart route', () => {
  // STP TC-CART-009 (FR-3.12): merge on CART-EXT-02 (partial: the merge runs
  // before the add, and the response carries the merge object)
  it('merges before POST /cart/items and adds to the merged cart', async () => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00'), product(C, 'Carrots', '0.75'));
    const { auth, userId } = await userWith(catalog);
    const token = await guestWith(catalog, [A, 2]);

    const res = await request(app(db, catalog))
      .post('/cart/items')
      .set('Authorization', auth)
      .set(SESSION, token)
      .send({ productId: A, quantity: 1 });

    expect(res.status).toBe(201);
    expect(res.body.merge).toEqual({ merged: true, adjustedProductIds: [] });
    expect(res.body.itemCount).toBe(3);
    expect(await userLines(userId)).toEqual({ [A]: [3, '1.00'] });
    expect((await guestCart(token)).status).toBe('MERGED');
  });

  // STP TC-CART-010 (FR-3.12): a failed request leaves both carts unchanged
  // (partial: the merge runs in the add's transaction, so a rejected add
  // undoes it and the next request merges)
  it('undoes the merge when the add that triggered it is rejected', async () => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00', 5));
    const { auth } = await userWith(catalog, [A, 2]);
    const token = await guestWith(catalog, [A, 2]);
    const before = await snapshot();

    const res = await request(app(db, catalog))
      .post('/cart/items')
      .set('Authorization', auth)
      .set(SESSION, token)
      .send({ productId: A, quantity: 2 });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_INVENTORY');
    expect(await snapshot()).toEqual(before);

    const retry = await request(app(db, catalog)).get('/cart').set('Authorization', auth).set(SESSION, token);
    expect(retry.body.merge).toEqual({ merged: true, adjustedProductIds: [] });
    expect(retry.body.itemCount).toBe(4);
  });

  // STP TC-CART-009 (FR-3.12): merge on CART-EXT-03 (partial)
  it('merges before PATCH /cart/items/{itemId}', async () => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00'), product(C, 'Carrots', '0.75'));
    const { auth, userId } = await userWith(catalog, [A, 1]);
    const itemId = (await request(app(db, catalog)).get('/cart').set('Authorization', auth)).body.items[0].id;
    const token = await guestWith(catalog, [C, 2]);

    const res = await request(app(db, catalog))
      .patch(`/cart/items/${itemId}`)
      .set('Authorization', auth)
      .set(SESSION, token)
      .send({ quantity: 5 });

    expect(res.status).toBe(200);
    expect(res.body.merge).toEqual({ merged: true, adjustedProductIds: [] });
    expect(await userLines(userId)).toEqual({ [A]: [5, '1.00'], [C]: [2, '0.75'] });
  });

  // STP TC-CART-009 (FR-3.12): merge on CART-EXT-04 (partial)
  it('merges before DELETE /cart/items/{itemId}', async () => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00'), product(C, 'Carrots', '0.75'));
    const { auth, userId } = await userWith(catalog, [A, 1]);
    const itemId = (await request(app(db, catalog)).get('/cart').set('Authorization', auth)).body.items[0].id;
    const token = await guestWith(catalog, [C, 2]);

    const res = await request(app(db, catalog)).delete(`/cart/items/${itemId}`).set('Authorization', auth).set(SESSION, token);

    expect(res.status).toBe(200);
    expect(res.body.merge).toEqual({ merged: true, adjustedProductIds: [] });
    expect(await userLines(userId)).toEqual({ [C]: [2, '0.75'] });
  });

  // STP TC-CART-009 (FR-3.12): merge on CART-INT-01, so a guest who logs in
  // during checkout continues with the merged cart (partial)
  it('merges on CART-INT-01, creating the user cart if they have none', async () => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00', 1));
    const { auth, userId } = await userWith(catalog);
    catalog.products.set(A, product(A, 'Apples', '1.00', 10));
    const token = await guestWith(catalog, [A, 2]);
    catalog.products.set(A, product(A, 'Apples', '1.00', 1));

    const res = await request(app(db, catalog))
      .get('/internal/carts/current')
      .set(KEY)
      .set('Authorization', auth)
      .set(SESSION, token);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      cartId: expect.any(String),
      status: 'ACTIVE',
      items: [expect.objectContaining({ productId: A, quantity: 1, unitPriceSnapshot: '1.00', lineTotal: '1.00' })],
      subtotal: '1.00',
      merge: { merged: true, adjustedProductIds: [A] },
    });
    expect(await userLines(userId)).toEqual({ [A]: [1, '1.00'] });

    const again = await request(app(db, catalog)).get('/internal/carts/current').set(KEY).set('Authorization', auth).set(SESSION, token);
    expect(again.status).toBe(200);
    expect(again.body).not.toHaveProperty('merge');
  });

  // STP TC-CART-010 (FR-3.12): PCAT-INT-01 failure during a merge on
  // CART-INT-01 is 502 with both carts unchanged (partial)
  it('returns 502 on CART-INT-01 when the merge cannot reach the Product Search Service', async () => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00'));
    const { auth } = await userWith(catalog);
    const token = await guestWith(catalog, [A, 2]);
    const before = await snapshot();

    const res = await request(app(db, down)).get('/internal/carts/current').set(KEY).set('Authorization', auth).set(SESSION, token);

    expect(res.status).toBe(502);
    expect(await snapshot()).toEqual(before);
  });
});

describe('guest-cart merge edge cases', () => {
  // STP TC-CART-009 (FR-3.12): a guest line whose product has left the
  // catalog is not carried over and is reported (partial)
  it('drops and reports a product that has left the catalog, including one in both carts', async () => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00'), product(B, 'Bread', '2.50'), product(C, 'Carrots', '0.75'));
    const { auth, userId } = await userWith(catalog, [B, 1]);
    const token = await guestWith(catalog, [A, 2], [B, 1], [C, 7]);
    catalog.products.delete(A);
    catalog.products.delete(B);
    catalog.products.set(C, product(C, 'Carrots', '0.75', 5));

    const res = await request(app(db, catalog)).get('/cart').set('Authorization', auth).set(SESSION, token);

    expect(res.status).toBe(200);
    expect(res.body.merge).toEqual({ merged: true, adjustedProductIds: [A, B, C] });
    // B's sum is capped at zero inventory, so the user's line goes too.
    expect(await userLines(userId)).toEqual({ [C]: [5, '0.75'] });
  });

  // STP TC-CART-009 (FR-3.12): an empty ACTIVE guest cart still merges
  // (partial)
  it('merges an empty guest cart, closing it with nothing adjusted', async () => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00'));
    const { auth, userId } = await userWith(catalog, [A, 1]);
    const token = await guestWith(catalog);

    const res = await request(app(db, catalog)).get('/cart').set('Authorization', auth).set(SESSION, token);

    expect(res.status).toBe(200);
    expect(res.body.merge).toEqual({ merged: true, adjustedProductIds: [] });
    expect(await userLines(userId)).toEqual({ [A]: [1, '1.00'] });
    expect((await guestCart(token)).status).toBe('MERGED');
  });

  // STP TC-CART-009 (FR-3.12): a token that resolves no ACTIVE guest cart is
  // ignored (partial: lapsed, unknown, converted)
  it('ignores a lapsed guest cart, marking it EXPIRED without merging', async () => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00'));
    const { auth, userId } = await userWith(catalog, [A, 1]);
    const token = await guestWith(catalog, [A, 2]);
    await db.query(`UPDATE carts SET expires_at = now() - interval '1 second' WHERE session_token_hash = $1`, [
      hashSessionToken(token),
    ]);

    const res = await request(app(db, catalog)).get('/cart').set('Authorization', auth).set(SESSION, token);

    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('merge');
    expect(res.headers['x-cart-session-token']).toBeUndefined();
    expect(await userLines(userId)).toEqual({ [A]: [1, '1.00'] });
    expect(await guestCart(token)).toMatchObject({ status: 'EXPIRED', lines: 1 });
  });

  it.each(['unknown', 'converted'] as const)('ignores a %s guest token alongside a bearer token', async (kind) => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00'));
    const { auth, userId } = await userWith(catalog, [A, 1]);
    let token = 'never-issued';
    if (kind === 'converted') {
      token = await guestWith(catalog, [A, 2]);
      await db.query(`UPDATE carts SET status = 'CONVERTED' WHERE session_token_hash = $1`, [hashSessionToken(token)]);
    }

    const res = await request(app(db, catalog)).get('/cart').set('Authorization', auth).set(SESSION, token);

    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('merge');
    expect(await userLines(userId)).toEqual({ [A]: [1, '1.00'] });
  });

  it('does not merge for a session token alone (guest request)', async () => {
    const catalog = mutableCatalog(product(A, 'Apples', '1.00'));
    const token = await guestWith(catalog, [A, 2]);

    const res = await request(app(db, catalog)).get('/cart').set(SESSION, token);

    expect(res.body).not.toHaveProperty('merge');
    expect((await guestCart(token)).status).toBe('ACTIVE');
  });

  // STP TC-CART-009 (FR-3.12): the guest cart is closed so a concurrent or
  // replayed request cannot merge it twice (partial: PGlite has one
  // connection, so the race is staged — a second merge completes while the
  // first waits on PCAT-INT-01, and the first then finds the guest cart
  // MERGED under its row lock)
  it('merges a guest cart only once when two merges race', async () => {
    const products = mutableCatalog(product(A, 'Apples', '1.00'));
    const { userId } = await userWith(products, [A, 1]);
    const token = await guestWith(products, [A, 2]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const slowFirst: ProductCatalog = {
      getProduct: async (id) => {
        if (calls++ === 0) await gate;
        return products.getProduct(id);
      },
    };
    const creds = { userId, sessionToken: token };

    const first = mergeGuestCart(db, slowFirst, creds);
    await new Promise((resolve) => setImmediate(resolve));
    const second = await mergeGuestCart(db, slowFirst, creds);
    release();

    expect(second).toEqual({ merged: true, adjustedProductIds: [] });
    expect(await first).toBeNull();
    expect(await userLines(userId)).toEqual({ [A]: [3, '1.00'] });
  });
});
