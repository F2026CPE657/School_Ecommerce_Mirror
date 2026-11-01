import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDb } from './helpers.ts';
import type { TestDb } from './helpers.ts';

// The checkout schema as the service's migrations build it (Checkout/Order
// Service ICD v1.2 §5.2, Tables 6-3..6-5; SRS v1.2 §3.4, §3.6.3). Runs
// against PGlite with search_path = checkout, as the service's connections
// have it. Covers STP v1.1 TC-DB-001, TC-DB-005, and TC-SEC-004 (all
// partial; docs/stp.md §13.4, §13.8).

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
}, 60_000);

afterAll(async () => {
  await db.pg.close();
});

async function columns(table: string): Promise<string[]> {
  const { rows } = await db.query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'checkout' AND table_name = $1 ORDER BY ordinal_position`,
    [table],
  );
  return (rows as { column_name: string }[]).map((r) => r.column_name);
}

async function shippingAddress(): Promise<string> {
  const { rows } = await db.query(
    `INSERT INTO order_shipping_addresses (line1, city, region, postal_code, country)
     VALUES ('12 Orchard Lane', 'Springfield', 'IL', '62704', 'US') RETURNING id`,
  );
  return (rows[0] as { id: string }).id;
}

function insertOrder(shippingAddressId: string, { contactEmail = 'a@example.com' as string | null } = {}) {
  return db.query(
    `INSERT INTO orders (user_id, shipping_address_id, contact_email, subtotal, tax, shipping_fee, total, currency)
     VALUES ($1, $2, $3, 9.98, 0.80, 5.00, 15.78, 'USD') RETURNING id`,
    [randomUUID(), shippingAddressId, contactEmail],
  );
}

function openSession(cartId: string, step = 'ADDRESS_COMPLETE') {
  return db.query(
    `INSERT INTO checkout_sessions (cart_id, session_token_hash, step, shipping_address, expires_at)
     VALUES ($1, $2, $3, '{}'::jsonb, now() + interval '30 minutes')`,
    [cartId, randomUUID(), step],
  );
}

describe('checkout schema (Checkout ICD §5.2)', () => {
  // STP TC-DB-005 (SRS §3.4): Verify each service's tables are created in its
  // own schema by its own versioned migrations ... (partial: the checkout
  // tables exist in the checkout schema only)
  it('creates its tables in the checkout schema (TC-DB-005)', async () => {
    const { rows } = await db.query(
      `SELECT table_schema, table_name FROM information_schema.tables
       WHERE table_name IN ('orders', 'order_items', 'payments', 'checkout_sessions', 'idempotency_keys',
                            'order_shipping_addresses', 'order_status_history')`,
    );
    expect(new Set((rows as { table_schema: string }[]).map((r) => r.table_schema))).toEqual(new Set(['checkout']));
    expect(rows).toHaveLength(7);
  });

  // STP TC-DB-001 (SRS §3.4): Verify foreign keys are enforced within each
  // schema (e.g., ... order_items → orders, orders → order_shipping_addresses
  // ...). (partial: the checkout schema's foreign keys)
  it('enforces orders → order_shipping_addresses and order_items/payments → orders (TC-DB-001)', async () => {
    await expect(insertOrder(randomUUID())).rejects.toThrow(/foreign key/i);
    await expect(
      db.query(
        `INSERT INTO order_items (order_id, position, product_id, product_name, quantity, unit_price, line_total)
         VALUES ($1, 0, $2, 'x', 1, 1.00, 1.00)`,
        [randomUUID(), randomUUID()],
      ),
    ).rejects.toThrow(/foreign key/i);
    await expect(
      db.query(`INSERT INTO payments (order_id, gateway_reference, method, status, amount) VALUES ($1, 'g', 'CARD', 'AUTHORIZED', 1)`, [
        randomUUID(),
      ]),
    ).rejects.toThrow(/foreign key/i);
    // A real order with its snapshot is fine; product_id is a logical reference (SDD §3.3).
    const { rows } = await insertOrder(await shippingAddress());
    const orderId = (rows[0] as { id: string }).id;
    await expect(
      db.query(
        `INSERT INTO order_items (order_id, position, product_id, product_name, quantity, unit_price, line_total)
         VALUES ($1, 0, $2, 'x', 1, 1.00, 1.00)`,
        [orderId, randomUUID()],
      ),
    ).resolves.toBeDefined();
  });

  it('requires contact_email and a consistent total on every order (Table 6-3)', async () => {
    await expect(insertOrder(await shippingAddress(), { contactEmail: null })).rejects.toThrow(/null/i);
    await expect(
      db.query(
        `INSERT INTO orders (shipping_address_id, contact_email, subtotal, tax, shipping_fee, total, currency)
         VALUES ($1, 'a@example.com', 9.98, 0.80, 5.00, 99.00, 'USD')`,
        [await shippingAddress()],
      ),
    ).rejects.toThrow(/check/i);
  });

  it('allows only AUTHORIZED and VOIDED payments (Table 6-5)', async () => {
    const { rows } = await insertOrder(await shippingAddress());
    const orderId = (rows[0] as { id: string }).id;
    const pay = (status: string) =>
      db.query(`INSERT INTO payments (order_id, gateway_reference, method, status, amount) VALUES ($1, 'g', 'CARD', $2, 15.78)`, [
        orderId,
        status,
      ]);

    await expect(pay('AUTHORIZED')).resolves.toBeDefined();
    await expect(pay('VOIDED')).resolves.toBeDefined();
    await expect(pay('CAPTURED')).rejects.toThrow(/check/i);
  });

  // STP TC-SEC-004 (SRS §3.6.3): Verify full card numbers and security codes
  // are never received, stored, or logged, and that only brand and last four
  // digits are retained. (partial: no column can hold card data beyond brand
  // and last four digits, which must be exactly four digits)
  it('has no column for card numbers, security codes, or expiry dates (TC-SEC-004)', async () => {
    for (const table of ['payments', 'checkout_sessions']) {
      const cols = await columns(table);
      expect(cols).toEqual(expect.arrayContaining(['card_brand', 'card_last4']));
      expect(cols.filter((c) => /card_number|pan|cvv|cvc|security_code|expiry|exp_month|exp_year/.test(c))).toEqual([]);
    }
    const { rows } = await insertOrder(await shippingAddress());
    await expect(
      db.query(
        `INSERT INTO payments (order_id, gateway_reference, method, status, amount, card_last4)
         VALUES ($1, 'g', 'CARD', 'AUTHORIZED', 1, '4111111111111111')`,
        [(rows[0] as { id: string }).id],
      ),
    ).rejects.toThrow();
  });

  it('allows one open checkout session per cart, any number of closed ones (§5.2)', async () => {
    const cartId = randomUUID();
    await openSession(cartId);

    await expect(openSession(cartId, 'PAYMENT_COMPLETE')).rejects.toThrow(/unique/i);
    await expect(openSession(cartId, 'CONFIRMED')).resolves.toBeDefined();
    await expect(openSession(cartId, 'EXPIRED')).resolves.toBeDefined();
    await expect(openSession(cartId, 'EXPIRED')).resolves.toBeDefined();
  });

  it('keeps the idempotency columns of §5.2, storing only 201 responses (§9.6)', async () => {
    expect(await columns('idempotency_keys')).toEqual([
      'key',
      'identity_ref',
      'request_hash',
      'response_status',
      'response_body',
      'created_at',
      'expires_at',
    ]);
    await expect(
      db.query(`INSERT INTO idempotency_keys (key, identity_ref, request_hash, response_status, response_body) VALUES ($1, 'i', 'r', 409, '{}')`, [
        randomUUID(),
      ]),
    ).rejects.toThrow(/check/i);
  });
});
