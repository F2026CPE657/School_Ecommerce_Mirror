import { randomUUID } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createMigratedPGlite } from '@ecommerce/shared/testing';

import { MIGRATIONS_DIR, SCHEMA } from '../src/schema.ts';

// The auth schema as the Auth Service's migrations build it (Auth ICD v1.2
// §4.2, Tables 5-4/5-5; SRS v1.2 §3.4). Runs against PGlite with
// search_path = auth, as the service's connections have it. Covers part of
// STP v1.1 TC-DB-001 (docs/stp.md §13.4); stp-security.test.ts covers the
// cascade from users.

let db: PGlite;

beforeAll(async () => {
  db = await createMigratedPGlite([{ schema: SCHEMA, dir: MIGRATIONS_DIR }]);
}, 60_000);

afterAll(async () => {
  await db.close();
});

function insertUser(displayName: string) {
  return db.query<{ id: string }>(
    `INSERT INTO users (email, password_hash, display_name) VALUES ($1, 'x', $2) RETURNING id`,
    [`${randomUUID()}@example.com`, displayName],
  );
}

function insertAddress(userId: string, country: string) {
  return db.query(
    `INSERT INTO addresses (user_id, line1, city, region, postal_code, country) VALUES ($1, '1 Main St', 'Huntsville', 'AL', '35801', $2)`,
    [userId, country],
  );
}

describe('auth schema (Auth ICD §4.2)', () => {
  it('limits display_name to 1-100 characters (Table 5-4)', async () => {
    await expect(insertUser('')).rejects.toThrow(/check/i);
    await expect(insertUser('x'.repeat(101))).rejects.toThrow(/check/i);
    await expect(insertUser('x'.repeat(100))).resolves.toBeDefined();
  });

  it('stores country as an ISO 3166-1 alpha-2 code (Table 5-5)', async () => {
    const { rows } = await insertUser('Test User');
    const userId = rows[0]!.id;

    await expect(insertAddress(userId, 'US')).resolves.toBeDefined();
    for (const country of ['us', 'USA', 'U1', '']) {
      await expect(insertAddress(userId, country)).rejects.toThrow(/check/i);
    }
  });

  // STP TC-DB-001 (SRS §3.4): Verify foreign keys are enforced within each
  // schema (e.g., ... addresses → users ...). (partial: addresses → users)
  it('enforces addresses → users (TC-DB-001)', async () => {
    await expect(insertAddress(randomUUID(), 'US')).rejects.toThrow(/foreign key/i);
  });
});
