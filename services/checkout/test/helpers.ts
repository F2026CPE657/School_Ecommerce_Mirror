import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import type { PGlite } from '@electric-sql/pglite';
import type { Express } from 'express';
import request from 'supertest';
import { vi } from 'vitest';

import { INTERNAL_KEY_HEADER, verifyAccessToken } from '@ecommerce/shared';
import type { TransactionalDb } from '@ecommerce/shared';
import {
  TEST_INTERNAL_API_KEY,
  createMigratedPGlite,
  signTestAccessToken,
  testKeys,
  testUserId,
} from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';
import type { CheckoutOptions } from '../src/app.ts';
import { httpCartReader } from '../src/carts.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { hashSessionToken } from '../src/identity.ts';
import type { AddressBook } from '../src/integrations/address-book.ts';
import { createStubNotifier } from '../src/integrations/notifier.ts';
import { createStubPaymentGateway, withResilience } from '../src/integrations/payment-gateway.ts';
import { MIGRATIONS_DIR, SCHEMA } from '../src/schema.ts';

// Each test file gets its own in-memory database built by the services' own
// migrations -- checkout's, plus cart's and search's, whose tables the order
// transaction reads and writes (schema-qualified: cart.carts,
// cart.cart_items, search.products) -- so the tests exercise the real SQL
// (row locks, transactions, rollbacks) rather than a stub. The search_path is
// checkout, as in production.
//
// The database is PGlite: the real PostgreSQL engine compiled to WebAssembly,
// running inside the test process, so no Postgres server is needed. It has a
// single connection, so createTestDb serializes access to it: a transaction
// (connect() ... release()) holds the connection exclusively, and every
// statement outside one waits for it, as it would wait on the row locks a
// transaction holds in PostgreSQL. Requests themselves still run
// concurrently (e.g. two confirmations both reading the cart and authorizing
// before either transaction starts).

const CART_MIGRATIONS = fileURLToPath(new URL('../../cart/migrations', import.meta.url));
const SEARCH_MIGRATIONS = fileURLToPath(new URL('../../product-search/migrations', import.meta.url));

/** "Produce" in the seed data; any category will do. */
const CATEGORY_ID = '00000000-0000-4000-a000-000000000001';

export type TestDb = TransactionalDb & { pg: PGlite };

/** A FIFO lock over PGlite's single connection. */
function createConnectionLock(): () => Promise<() => void> {
  let tail = Promise.resolve();
  return async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = tail;
    tail = tail.then(() => held);
    await previous;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        release();
      }
    };
  };
}

export async function createTestDb(): Promise<TestDb> {
  const pg = await createMigratedPGlite([
    { schema: SCHEMA, dir: MIGRATIONS_DIR },
    { schema: 'cart', dir: CART_MIGRATIONS },
    { schema: 'search', dir: SEARCH_MIGRATIONS },
  ]);
  const raw = async (text: string, values?: unknown[]) => {
    const { rows } = await pg.query(text, values as unknown[] | undefined);
    return { rows: rows as unknown[] };
  };
  const acquire = createConnectionLock();
  return {
    pg,
    async query(text, values) {
      const release = await acquire();
      try {
        return await raw(text, values);
      } finally {
        release();
      }
    },
    async connect() {
      const release = await acquire();
      return { query: raw, release: () => release() };
    },
  };
}

/** The headers the fake Cart Service saw on one CART-INT-01 call. */
export type CartCall = Record<string, string>;

/**
 * A stand-in for the Cart Service's CART-INT-01 (GET /internal/carts/current,
 * Cart Service ICD §5.4), as a `fetch` for httpCartReader. It answers from
 * the cart and search tables in the test database the way the Cart Service
 * does: 401 for a missing or wrong X-Internal-Key or a rejected bearer token;
 * the user's ACTIVE cart for a bearer token, else the unexpired ACTIVE guest
 * cart for X-Cart-Session-Token (no merge); 404 CART_NOT_FOUND when there is
 * none; 409 INSUFFICIENT_INVENTORY listing any line over stock (or whose
 * product is gone); otherwise 200 {cartId, status, items, subtotal}.
 * `calls` records each request's headers; set `unreachable` to make every
 * call fail as a refused connection would.
 */
export function fakeCartService(db: TestDb) {
  const state = { calls: [] as CartCall[], unreachable: false };
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const error = (status: number, code: string, details: object = {}) =>
    reply(status, { error: { code, message: code, details } });

  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = { ...(init?.headers as Record<string, string>) };
    state.calls.push(headers);
    if (state.unreachable) throw new TypeError('fetch failed: connect ECONNREFUSED');
    if (!String(input).endsWith('/internal/carts/current')) return error(404, 'RESOURCE_NOT_FOUND');
    if (headers[INTERNAL_KEY_HEADER] !== TEST_INTERNAL_API_KEY) return error(401, 'UNAUTHORIZED');

    let cart: { id: string } | undefined;
    const bearer = headers.Authorization;
    const sessionToken = headers['X-Cart-Session-Token'];
    if (bearer) {
      let userId: string;
      try {
        userId = verifyAccessToken(bearer.replace(/^Bearer /, ''), testKeys.publicKey).sub;
      } catch {
        return error(401, 'UNAUTHORIZED');
      }
      const { rows } = await db.query(
        `SELECT id FROM cart.carts WHERE user_id = $1 AND status = 'ACTIVE' ORDER BY updated_at DESC LIMIT 1`,
        [userId],
      );
      cart = rows[0] as { id: string } | undefined;
    } else if (sessionToken) {
      const { rows } = await db.query(
        `SELECT id FROM cart.carts WHERE session_token_hash = $1 AND status = 'ACTIVE'
           AND (expires_at IS NULL OR expires_at > now())`,
        [hashSessionToken(sessionToken)],
      );
      cart = rows[0] as { id: string } | undefined;
    }
    if (!cart) return error(404, 'CART_NOT_FOUND');

    const { rows } = await db.query(
      `SELECT i.id, i.product_id AS "productId", i.product_name_snapshot AS name, i.quantity,
         i.unit_price_snapshot::text AS "unitPriceSnapshot",
         (i.quantity * i.unit_price_snapshot)::numeric(12, 2)::text AS "lineTotal",
         p.inventory_count AS stock
       FROM cart.cart_items i LEFT JOIN search.products p ON p.id = i.product_id
       WHERE i.cart_id = $1 ORDER BY i.created_at, i.id`,
      [cart.id],
    );
    const items = rows as (Record<string, unknown> & { productId: string; quantity: number; lineTotal: string; stock: number | null })[];
    const short = items.filter((i) => (i.stock ?? 0) < i.quantity).map((i) => i.productId);
    if (short.length > 0) return error(409, 'INSUFFICIENT_INVENTORY', { productIds: short });
    const cents = items.reduce((sum, i) => sum + Math.round(Number(i.lineTotal) * 100), 0);
    return reply(200, {
      cartId: cart.id,
      status: 'ACTIVE',
      items: items.map(({ stock: _stock, ...item }) => item),
      subtotal: (cents / 100).toFixed(2),
    });
  }) as typeof fetch;

  return Object.assign(state, { fetch: fetchFn });
}

/**
 * A test app wired to stubs; the stubs are returned so tests can inspect or
 * rig them. `paymentGateway` is the stub gateway itself (its `described`,
 * `authorizations`, and `voids` record every call); the app reaches it
 * through withResilience, as in production, with a 200 ms timeout (or
 * `gatewayTimeoutMs`).
 * `notifier.sent` records every Notification.send payload; `gatewayLog` the
 * gateway-timing log lines. The acting cart comes from fakeCartService through
 * the real httpCartReader (CART-INT-01); `cartService` exposes its calls.
 */
export function buildApp(
  db: TransactionalDb,
  overrides: Partial<CheckoutOptions> = {},
  { gatewayTimeoutMs = 200 }: { gatewayTimeoutMs?: number } = {},
) {
  const paymentGateway = createStubPaymentGateway();
  const notifier = createStubNotifier({ deliver: () => {} });
  const addressBook = { getSavedAddress: vi.fn<AddressBook['getSavedAddress']>() };
  const gatewayLog: string[] = [];
  const config = { ...DEFAULT_CONFIG, paymentGatewayTimeoutMs: gatewayTimeoutMs };
  const cartService = fakeCartService(db as TestDb);
  const options: CheckoutOptions = {
    config,
    tokens: { jwtPublicKey: testKeys.publicKey },
    paymentGateway: withResilience(paymentGateway, { timeoutMs: config.paymentGatewayTimeoutMs }),
    addressBook,
    notifier,
    cartReader: httpCartReader('http://cart.test', TEST_INTERNAL_API_KEY, cartService.fetch),
    internalApiKey: TEST_INTERNAL_API_KEY,
    log: (line) => gatewayLog.push(line),
    ...overrides,
  };
  return { app: createApp(db, options), paymentGateway, notifier, addressBook, gatewayLog, cartService };
}

// --- seed data ---------------------------------------------------------------

export async function seedProduct(
  db: TestDb,
  { price = '4.99', inventory = 10, name = 'Organic Bananas (1 lb)' } = {},
): Promise<string> {
  const { rows } = await db.query(
    `INSERT INTO search.products (sku, name, price, brand, category_id, inventory_count)
     VALUES ($1, $2, $3, 'TestBrand', $4, $5) RETURNING id`,
    [`T-${randomUUID()}`, name, price, CATEGORY_ID, inventory],
  );
  return (rows[0] as { id: string }).id;
}

export interface SeedLine {
  productId: string;
  quantity: number;
  price?: string;
  name?: string;
}

async function addLines(db: TestDb, cartId: string, lines: SeedLine[]): Promise<void> {
  for (const line of lines) {
    await db.query(
      `INSERT INTO cart.cart_items (cart_id, product_id, product_name_snapshot, unit_price_snapshot, quantity)
       VALUES ($1, $2, $3, $4, $5)`,
      [cartId, line.productId, line.name ?? 'Organic Bananas (1 lb)', line.price ?? '4.99', line.quantity],
    );
  }
}

/** A guest cart holding `lines`; returns its session token. */
export async function seedGuestCart(db: TestDb, lines: SeedLine[]): Promise<{ token: string; cartId: string }> {
  const token = randomBytes(16).toString('base64url');
  const { rows } = await db.query(
    `INSERT INTO cart.carts (session_token_hash, expires_at) VALUES ($1, now() + interval '30 days') RETURNING id`,
    [hashSessionToken(token)],
  );
  const cartId = (rows[0] as { id: string }).id;
  await addLines(db, cartId, lines);
  return { token, cartId };
}

/** An ACTIVE cart for registered user `userId` (a name; see userUuid), holding `lines`. */
export async function seedUserCart(db: TestDb, userId: string, lines: SeedLine[]): Promise<string> {
  const { rows } = await db.query(`INSERT INTO cart.carts (user_id) VALUES ($1) RETURNING id`, [userUuid(userId)]);
  const cartId = (rows[0] as { id: string }).id;
  await addLines(db, cartId, lines);
  return cartId;
}

// --- credentials -------------------------------------------------------------

export type Headers = Record<string, string>;

export function guest(token: string): Headers {
  return { 'X-Cart-Session-Token': token };
}

/**
 * The user id (a UUID, as the Auth Service issues and the user_id columns
 * hold) the tests use for the user called `name`; the same name always gives
 * the same id. A UUID is passed through unchanged.
 */
export function userUuid(name: string): string {
  return testUserId(name);
}

/**
 * A registered user's Authorization header: an RS256 access token as the Auth
 * Service issues it, for the user called `name` (sub = userUuid(name), email
 * `${name}@example.com`).
 */
export function user(name: string, claims: Record<string, unknown> = {}): Headers {
  return {
    Authorization: `Bearer ${signTestAccessToken(userUuid(name), { claims: { email: `${name}@example.com`, ...claims } })}`,
  };
}

// --- driving the wizard -------------------------------------------------------

export const ADDRESS = {
  line1: '12 Orchard Lane',
  line2: 'Apt 4B',
  city: 'Springfield',
  region: 'IL',
  postalCode: '62704',
  country: 'US',
};

export function post(app: Express, path: string, headers: Headers, body?: unknown) {
  const req = request(app).post(path).set(headers);
  return body === undefined ? req : req.send(body as object);
}

export function get(app: Express, path: string, headers: Headers) {
  return request(app).get(path).set(headers);
}

/** Steps 1-3; returns the summary body. Fails the test if any step does. */
export async function walkToReview(
  app: Express,
  headers: Headers,
  { paymentToken = 'tok_visa', address = ADDRESS }: { paymentToken?: string; address?: object } = {},
) {
  const isGuest = 'X-Cart-Session-Token' in headers && !('Authorization' in headers);
  const step1 = await post(app, '/checkout/address', headers, {
    address,
    ...(isGuest ? { contactEmail: 'guest@example.com' } : {}),
  });
  if (step1.status !== 200) throw new Error(`address step: ${step1.status} ${JSON.stringify(step1.body)}`);
  const step2 = await post(app, '/checkout/payment-method', headers, { method: 'CARD', paymentToken });
  if (step2.status !== 200) throw new Error(`payment step: ${step2.status} ${JSON.stringify(step2.body)}`);
  const step3 = await get(app, '/checkout/summary', headers);
  if (step3.status !== 200) throw new Error(`summary step: ${step3.status} ${JSON.stringify(step3.body)}`);
  return step3.body as { summaryVersion: string; total: string; checkoutId: string };
}

export function confirm(app: Express, headers: Headers, summaryVersion: string, key: string = randomUUID()) {
  return post(app, '/checkout/confirm', { ...headers, 'Idempotency-Key': key }, { summaryVersion });
}

export async function count(db: TestDb, sql: string, values: unknown[] = []): Promise<number> {
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${sql}`, values);
  return (rows[0] as { n: number }).n;
}

export async function inventoryOf(db: TestDb, productId: string): Promise<number> {
  const { rows } = await db.query('SELECT inventory_count AS n FROM search.products WHERE id = $1', [productId]);
  return (rows[0] as { n: number }).n;
}
