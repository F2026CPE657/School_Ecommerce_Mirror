import { vi } from 'vitest';

import type { Db } from './db.ts';

// Test helpers only; imported as '@ecommerce/shared/testing' so services'
// runtime code never pulls in vitest. No SRS functional requirement
// (docs/srs.md).

/** A database that answers every query with `rows`. */
export function dbUp(rows: unknown[] = []): Db {
  return { query: vi.fn().mockResolvedValue({ rows }) };
}

/** A database that refuses every query, as an unreachable server would. */
export function dbDown(): Db {
  return { query: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) };
}
