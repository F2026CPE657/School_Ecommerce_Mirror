import jwt from 'jsonwebtoken';
import { vi } from 'vitest';

import type { Db } from '@ecommerce/shared';

import { createApp } from '../src/app.ts';
import type { CatalogProduct, ProductCatalog } from '../src/catalog.ts';

export const JWT_SECRET = 'test-jwt-secret';
export const SERVICE_JWT_SECRET = 'test-service-jwt-secret';

export const CART_ID = '00000000-0000-4000-c000-000000000001';
export const OTHER_CART_ID = '00000000-0000-4000-c000-000000000002';
export const ITEM_ID = '00000000-0000-4000-d000-000000000001';
export const PRODUCT_ID = '00000000-0000-4000-b000-000000000008';

export const CHEDDAR: CatalogProduct = {
  id: PRODUCT_ID,
  name: 'Sharp Cheddar Cheese',
  price: '4.99',
  inventoryCount: 40,
};

/**
 * A database that answers successive queries with successive `results` (each
 * a list of rows), and fails any query beyond them.
 */
export function scriptedDb(...results: unknown[][]): Db & { query: ReturnType<typeof vi.fn> } {
  const query = vi.fn();
  for (const rows of results) query.mockResolvedValueOnce({ rows });
  query.mockRejectedValue(new Error('unexpected query'));
  return { query };
}

/** A catalog holding just `products`. */
export function catalogOf(...products: CatalogProduct[]): ProductCatalog & { getProduct: ReturnType<typeof vi.fn> } {
  return { getProduct: vi.fn(async (id: string) => products.find((p) => p.id === id) ?? null) };
}

export function app(db: Db, catalog: ProductCatalog = catalogOf(CHEDDAR)) {
  return createApp(db, { catalog, jwtSecret: JWT_SECRET, serviceJwtSecret: SERVICE_JWT_SECRET });
}

/** An Authorization header for a registered user. */
export function userAuth(sub = 'user-1', secret = JWT_SECRET): string {
  return `Bearer ${jwt.sign({ sub }, secret, { algorithm: 'HS256' })}`;
}

/** An Authorization header for a service-to-service caller. */
export function serviceAuth(sub = 'checkout', secret = SERVICE_JWT_SECRET): string {
  return `Bearer ${jwt.sign({ sub }, secret, { algorithm: 'HS256' })}`;
}
