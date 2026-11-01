import { randomUUID } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import { vi } from 'vitest';

import type { Db, TransactionalDb } from '@ecommerce/shared';
import {
  TEST_INTERNAL_API_KEY,
  createMigratedPGlite,
  signTestAccessToken,
  testKeys,
  testUserId,
} from '@ecommerce/shared/testing';
import type { TestTokenOptions } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';
import type { CartOptions } from '../src/app.ts';
import type { CatalogProduct, ProductCatalog } from '../src/catalog.ts';
import { MIGRATIONS_DIR, SCHEMA } from '../src/schema.ts';

/** The INTERNAL_API_KEY the test app expects in X-Internal-Key. */
export const INTERNAL_API_KEY = TEST_INTERNAL_API_KEY;

export const PRODUCT_ID = '00000000-0000-4000-b000-000000000008';
export const BANANAS_ID = '00000000-0000-4000-b000-000000000001';

export const CHEDDAR: CatalogProduct = {
  id: PRODUCT_ID,
  name: 'Sharp Cheddar Cheese',
  price: '4.99',
  inventoryCount: 40,
};

export const BANANAS: CatalogProduct = {
  id: BANANAS_ID,
  name: 'Organic Bananas (1 lb)',
  price: '0.69',
  inventoryCount: 150,
};

export type TestDb = TransactionalDb & { pg: PGlite };

/**
 * A fresh in-memory PostgreSQL (PGlite) with the cart schema built by the
 * service's own migrations, search_path = cart as in production. It has a
 * single connection, so a "transaction" is BEGIN ... COMMIT on it and
 * requests run one after another.
 */
export async function createTestDb(): Promise<TestDb> {
  const pg = await createMigratedPGlite([{ schema: SCHEMA, dir: MIGRATIONS_DIR }]);
  const query = async (text: string, values?: unknown[]) => {
    const { rows } = await pg.query(text, values as unknown[] | undefined);
    return { rows: rows as unknown[] };
  };
  return { pg, query, connect: async () => ({ query, release: () => {} }) };
}

/** `db` with `fail` thrown by every query whose SQL contains `sqlFragment`. */
export function failingOn(db: TestDb, sqlFragment: string, fail: Error = new Error('boom')): TestDb {
  const query = async (text: string, values?: unknown[]) => {
    if (text.includes(sqlFragment)) throw fail;
    return db.query(text, values);
  };
  return { pg: db.pg, query, connect: async () => ({ query, release: () => {} }) };
}

/**
 * A database that answers successive queries with successive `results` (each
 * a list of rows), and fails any query beyond them.
 */
export function scriptedDb(...results: unknown[][]): TransactionalDb & { query: ReturnType<typeof vi.fn> } {
  const query = vi.fn();
  for (const rows of results) query.mockResolvedValueOnce({ rows });
  query.mockRejectedValue(new Error('unexpected query'));
  return { query, connect: async () => ({ query, release: () => {} }) };
}

/** Gives a plain Db (e.g. dbUp()) the connect() a TransactionalDb needs. */
export function transactional(db: Db): TransactionalDb {
  return { ...db, connect: async () => ({ ...db, release: () => {} }) };
}

/** A catalog holding just `products`. */
export function catalogOf(...products: CatalogProduct[]): ProductCatalog & { getProduct: ReturnType<typeof vi.fn> } {
  return { getProduct: vi.fn(async (id: string) => products.find((p) => p.id === id) ?? null) };
}

export function app(db: TransactionalDb, catalog: ProductCatalog = catalogOf(CHEDDAR, BANANAS), options: Partial<CartOptions> = {}) {
  return createApp(db, { catalog, jwtPublicKey: testKeys.publicKey, internalApiKey: INTERNAL_API_KEY, ...options });
}

/** An Authorization header for a registered user: an RS256 access token as the Auth Service issues it. */
export function userAuth(sub = 'user-1', options: TestTokenOptions = {}): string {
  // Test user names become stable UUIDs, as Auth issues (an empty sub stays empty).
  return `Bearer ${signTestAccessToken(sub === '' ? '' : testUserId(sub), options)}`;
}

/** An Authorization header for a brand-new user, so tests sharing a database don't share carts. */
export function newUser(): { auth: string; userId: string } {
  const userId = randomUUID();
  return { auth: userAuth(userId), userId };
}
