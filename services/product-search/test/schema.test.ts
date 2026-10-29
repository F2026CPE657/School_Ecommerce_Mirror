import { randomUUID } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createMigratedPGlite } from '@ecommerce/shared/testing';

import { MIGRATIONS_DIR, SCHEMA } from '../src/schema.ts';

// The search schema as the Product Search Service's migrations build it
// (Product Search ICD v1.2 §4.2, §4.2.1; SRS v1.2 §3.4). Runs against PGlite
// with search_path = search, as the service's connections have it. Covers
// part of STP v1.1 TC-DB-001 (docs/stp.md §13.4).

let db: PGlite;

beforeAll(async () => {
  db = await createMigratedPGlite([{ schema: SCHEMA, dir: MIGRATIONS_DIR }]);
}, 60_000);

afterAll(async () => {
  await db.close();
});

/** The definition of each index on products and product_images. */
async function indexes(): Promise<string[]> {
  const { rows } = await db.query<{ indexdef: string }>(
    `SELECT indexdef FROM pg_indexes WHERE schemaname = 'search' AND tablename IN ('products', 'product_images')`,
  );
  return rows.map((r) => r.indexdef);
}

describe('search schema (PS ICD §4.2)', () => {
  // PS ICD §4.2.1 Required Indexing Strategy (FR-2.2, FR-2.4, FR-2.10, FR-2.11).
  it('has every index §4.2.1 requires', async () => {
    const defs = await indexes();
    const has = (pattern: RegExp) => expect(defs.some((d) => pattern.test(d)), String(pattern)).toBe(true);

    has(/USING gin \(name (public\.)?gin_trgm_ops\)/);
    has(/USING gin \(description (public\.)?gin_trgm_ops\)/);
    has(/USING btree \(category_id, price, brand\)/);
    has(/USING btree \(price\)/);
    has(/USING btree \(lower\(brand\)\)/);
    has(/USING btree \(name\)/);
    has(/UNIQUE INDEX .* USING btree \(sku\)/);
    has(/product_images USING btree \(product_id, sort_order\)/);
  });

  // STP TC-DB-001 (SRS §3.4): Verify foreign keys are enforced within each
  // schema (e.g., ... product_images → products). (partial: the search
  // schema's foreign keys)
  it('enforces product_images → products and products → categories (TC-DB-001)', async () => {
    await expect(db.query(`INSERT INTO product_images (product_id, url) VALUES ($1, '/x.jpg')`, [randomUUID()])).rejects.toThrow(
      /foreign key/i,
    );
    await expect(
      db.query(`INSERT INTO products (sku, name, price, brand, category_id) VALUES ('T-1', 'x', 1, 'b', $1)`, [randomUUID()]),
    ).rejects.toThrow(/foreign key/i);
  });

  it('loads the sample catalog (migration 002)', async () => {
    const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM products WHERE sku LIKE 'PRD-%'`);
    expect(rows[0]!.n).toBe(11);
  });
});
