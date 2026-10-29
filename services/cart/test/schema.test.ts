import { randomUUID } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createMigratedPGlite } from '@ecommerce/shared/testing';

import { MIGRATIONS_DIR, SCHEMA } from '../src/schema.ts';

// The cart schema as the Cart Service's migrations build it (Cart ICD v1.2
// §5.2, Tables 6-2/6-3; SRS v1.2 §3.4). Runs against PGlite with
// search_path = cart, as the service's connections have it. Covers STP v1.1
// TC-DB-001 (partial) and TC-DB-003 (docs/stp.md §13.4).

let db: PGlite;

beforeAll(async () => {
  db = await createMigratedPGlite([{ schema: SCHEMA, dir: MIGRATIONS_DIR }]);
}, 60_000);

afterAll(async () => {
  await db.close();
});

async function userCart(): Promise<string> {
  const { rows } = await db.query<{ id: string }>('INSERT INTO carts (user_id) VALUES ($1) RETURNING id', [randomUUID()]);
  return rows[0]!.id;
}

function addItem(cartId: string, productId: string, quantity = 1) {
  return db.query(
    `INSERT INTO cart_items (cart_id, product_id, product_name_snapshot, unit_price_snapshot, quantity)
     VALUES ($1, $2, 'Sharp Cheddar Cheese', 4.99, $3)`,
    [cartId, productId, quantity],
  );
}

describe('cart schema (Cart ICD §5.2)', () => {
  // STP TC-DB-003 (SRS §3.4): Verify the composite uniqueness constraint on
  // cart_items (cart_id, product_id).
  it('allows a product at most once per cart (TC-DB-003)', async () => {
    const cartId = await userCart();
    const productId = randomUUID();
    await addItem(cartId, productId);

    await expect(addItem(cartId, productId)).rejects.toThrow(/unique/i);
    // The same product in another cart is fine.
    await expect(addItem(await userCart(), productId)).resolves.toBeDefined();
  });

  // STP TC-DB-001 (SRS §3.4): Verify foreign keys are enforced within each
  // schema (e.g., cart_items → carts, ...). (partial: cart_items → carts)
  it('enforces cart_items → carts, but has no foreign key to the catalog (TC-DB-001)', async () => {
    await expect(addItem(randomUUID(), randomUUID())).rejects.toThrow(/foreign key/i);
    // product_id is a logical reference to search.products (SDD §3.3).
    await expect(addItem(await userCart(), randomUUID())).resolves.toBeDefined();
  });

  it('stores the name snapshot as product_name_snapshot and rejects a zero quantity (Table 6-2)', async () => {
    const cartId = await userCart();

    await expect(addItem(cartId, randomUUID(), 0)).rejects.toThrow(/check/i);
    const { rows } = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'cart' AND table_name = 'cart_items'`,
    );
    expect(rows.map((r) => r.column_name)).toContain('product_name_snapshot');
    expect(rows.map((r) => r.column_name)).not.toContain('name');
  });

  it('allows the Table 6-3 statuses, including MERGED, and nothing else', async () => {
    for (const status of ['ACTIVE', 'CONVERTED', 'MERGED', 'EXPIRED']) {
      await expect(db.query('UPDATE carts SET status = $2 WHERE id = $1', [await userCart(), status])).resolves.toBeDefined();
    }
    await expect(db.query(`UPDATE carts SET status = 'PAID' WHERE id = $1`, [await userCart()])).rejects.toThrow(/check/i);
  });

  it('keys a cart to a UUID user_id or a guest session_token_hash, never both or neither (Table 6-3)', async () => {
    await expect(db.query(`INSERT INTO carts (user_id) VALUES ('user-1')`)).rejects.toThrow(/uuid/i);
    await expect(db.query('INSERT INTO carts (user_id, session_token_hash) VALUES ($1, $2)', [randomUUID(), 'h'])).rejects.toThrow(/check/i);
    await expect(db.query('INSERT INTO carts DEFAULT VALUES')).rejects.toThrow(/check/i);
    await expect(
      db.query(`INSERT INTO carts (session_token_hash, expires_at) VALUES ($1, now() + interval '1 day')`, [randomUUID()]),
    ).resolves.toBeDefined();
  });

  it('allows one ACTIVE cart per user', async () => {
    const userId = randomUUID();
    await db.query('INSERT INTO carts (user_id) VALUES ($1)', [userId]);

    await expect(db.query('INSERT INTO carts (user_id) VALUES ($1)', [userId])).rejects.toThrow(/unique/i);
    await expect(db.query(`INSERT INTO carts (user_id, status) VALUES ($1, 'CONVERTED')`, [userId])).resolves.toBeDefined();
  });
});
