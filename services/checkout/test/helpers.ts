import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import jwt from 'jsonwebtoken';
import type { Express } from 'express';
import request from 'supertest';
import { vi } from 'vitest';

import { createApp } from '../src/app.ts';
import type { CheckoutOptions } from '../src/app.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import type { TransactionalDb } from '../src/db.ts';
import { hashSessionToken } from '../src/identity.ts';
import type { AddressBook } from '../src/integrations/address-book.ts';
import { createStubAddressValidator } from '../src/integrations/address-validation.ts';
import type { Notifier } from '../src/integrations/notifier.ts';
import { createStubPaymentGateway } from '../src/integrations/payment-gateway.ts';

// Each test file gets its own in-memory database built from
// .devcontainer/initdb.sql, so the tests exercise the real SQL (row locks,
// transactions, rollbacks) rather than a stub.
//
// The database is PGlite: the real PostgreSQL engine compiled to WebAssembly,
// running inside the test process, so no Postgres server is needed. It has a
// single connection, so requests run one after another.

const INITDB_SQL = new URL('../../../.devcontainer/initdb.sql', import.meta.url);

export const JWT_SECRET = 'test-jwt-secret';
/** "Produce" in the seed data; any category will do. */
const CATEGORY_ID = '00000000-0000-4000-a000-000000000001';

export type TestDb = TransactionalDb & { pg: PGlite };

export async function createTestDb(): Promise<TestDb> {
  const pg = new PGlite({ extensions: { pg_trgm } });
  await pg.exec(await readFile(INITDB_SQL, 'utf8'));
  const query = async (text: string, values?: unknown[]) => {
    const { rows } = await pg.query(text, values as unknown[] | undefined);
    return { rows: rows as unknown[] };
  };
  return { pg, query, connect: async () => ({ query, release: () => {} }) };
}

/** A test app wired to stubs; the stubs are returned so tests can inspect or rig them. */
export function buildApp(db: TransactionalDb, overrides: Partial<CheckoutOptions> = {}) {
  const paymentGateway = createStubPaymentGateway();
  const notifier = { orderConfirmed: vi.fn<Notifier['orderConfirmed']>() };
  const addressBook = { getSavedAddress: vi.fn<AddressBook['getSavedAddress']>() };
  const options: CheckoutOptions = {
    config: { ...DEFAULT_CONFIG, paymentGatewayTimeoutMs: 200, addressValidationTimeoutMs: 200 },
    tokens: { jwtSecret: JWT_SECRET },
    paymentGateway,
    addressValidator: createStubAddressValidator(),
    addressBook,
    notifier,
    ...overrides,
  };
  return { app: createApp(db, options), paymentGateway, notifier, addressBook };
}

// --- seed data ---------------------------------------------------------------

export async function seedProduct(
  db: TestDb,
  { price = '4.99', inventory = 10, name = 'Organic Bananas (1 lb)' } = {},
): Promise<string> {
  const { rows } = await db.query(
    `INSERT INTO products (sku, name, price, brand, category_id, inventory_count)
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
      `INSERT INTO cart_items (cart_id, product_id, name, unit_price_snapshot, quantity) VALUES ($1, $2, $3, $4, $5)`,
      [cartId, line.productId, line.name ?? 'Organic Bananas (1 lb)', line.price ?? '4.99', line.quantity],
    );
  }
}

/** A guest cart holding `lines`; returns its session token. */
export async function seedGuestCart(db: TestDb, lines: SeedLine[]): Promise<{ token: string; cartId: string }> {
  const token = randomBytes(16).toString('base64url');
  const { rows } = await db.query(
    `INSERT INTO carts (session_token_hash, expires_at) VALUES ($1, now() + interval '30 days') RETURNING id`,
    [hashSessionToken(token)],
  );
  const cartId = (rows[0] as { id: string }).id;
  await addLines(db, cartId, lines);
  return { token, cartId };
}

/** An ACTIVE cart for registered user `userId`, holding `lines`. */
export async function seedUserCart(db: TestDb, userId: string, lines: SeedLine[]): Promise<string> {
  const { rows } = await db.query(`INSERT INTO carts (user_id) VALUES ($1) RETURNING id`, [userId]);
  const cartId = (rows[0] as { id: string }).id;
  await addLines(db, cartId, lines);
  return cartId;
}

// --- credentials -------------------------------------------------------------

export type Headers = Record<string, string>;

export function guest(token: string): Headers {
  return { 'X-Cart-Session-Token': token };
}

export function user(sub: string, claims: Record<string, unknown> = { email: `${sub}@example.com` }): Headers {
  return { Authorization: `Bearer ${jwt.sign({ sub, ...claims }, JWT_SECRET, { algorithm: 'HS256' })}` };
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
  const { rows } = await db.query('SELECT inventory_count AS n FROM products WHERE id = $1', [productId]);
  return (rows[0] as { n: number }).n;
}
