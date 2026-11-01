import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import type { Db } from '@ecommerce/shared';
import { signTestAccessToken } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';

// Featured products (PCAT-EXT-05), product detail (PCAT-EXT-02), and category
// navigation (PCAT-EXT-03, PCAT-EXT-04) with a stubbed database: parameter
// validation, malformed ids rejected without a query, route precedence, and
// the ignored Authorization header. search.db.test.ts checks the results
// against the real schema. Covers STP v1.1 TC-SRCH-004, 008, 012 (partial
// here) and partial TC-INT-010 (docs/stp.md §13.2, §13.5).

/** A database answering every query with no rows. */
function emptyDb() {
  const query = vi.fn(async (_text: string, _values?: unknown[]) => ({ rows: [] as unknown[] }));
  return { query } satisfies Db;
}

const VALIDATION = (parameter: string) => ({
  error: { code: 'VALIDATION_ERROR', message: expect.any(String), details: { parameter } },
});
const NOT_FOUND = { error: { code: 'RESOURCE_NOT_FOUND', message: expect.any(String), details: {} } };

describe('GET /products/featured (PCAT-EXT-05)', () => {
  // STP TC-SRCH-012 (FR-2.9): Verify limit is honored from 1 to 50 and
  // rejected outside that range (partial: default 10 and the bounds reach the
  // query as its LIMIT; 0, 51, and non-integers are 400)
  it.each([
    ['', 10],
    ['?limit=1', 1],
    ['?limit=50', 50],
  ])('passes limit %s to the query as %i', async (qs, limit) => {
    const db = emptyDb();
    const res = await request(createApp(db)).get(`/products/featured${qs}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [] });
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.query.mock.calls[0]![0]).toMatch(/WHERE p\.is_featured/);
    expect(db.query.mock.calls[0]![1]).toEqual([limit]);
  });

  it.each(['limit=0', 'limit=51', 'limit=abc', 'limit=2.5', 'limit=-1', 'limit=1&limit=2'])(
    'rejects %s with 400 VALIDATION_ERROR',
    async (qs) => {
      const db = emptyDb();
      const res = await request(createApp(db)).get(`/products/featured?${qs}`);

      expect(res.status).toBe(400);
      expect(res.body).toEqual(VALIDATION('limit'));
      expect(db.query).not.toHaveBeenCalled();
    },
  );
});

describe('GET /products/{productId} (PCAT-EXT-02)', () => {
  // STP TC-SRCH-008 (FR-2.5): Verify a malformed id returns 404 (partial:
  // without querying the database, PS ICD §8.3)
  it.each(['bananas', '00000000-0000-4000-b000-00000000000', '00000000-0000-4000-b000-000000000001x'])(
    'returns 404 RESOURCE_NOT_FOUND for the malformed id %s',
    async (id) => {
      const db = emptyDb();
      const res = await request(createApp(db)).get(`/products/${id}`);

      expect(res.status).toBe(404);
      expect(res.body).toEqual(NOT_FOUND);
      expect(db.query).not.toHaveBeenCalled();
    },
  );

  // STP TC-SRCH-008 (FR-2.5): Verify an unknown id returns 404 (partial:
  // stubbed database)
  it('returns 404 RESOURCE_NOT_FOUND for an unknown id', async () => {
    const res = await request(createApp(emptyDb())).get('/products/00000000-0000-4000-b000-0000000000ff');

    expect(res.status).toBe(404);
    expect(res.body).toEqual(NOT_FOUND);
  });
});

describe('GET /categories and GET /categories/{categoryId} (PCAT-EXT-03, PCAT-EXT-04)', () => {
  // STP TC-INT-010 (SRS §3.1.4): Verify PCAT-EXT-03 conforms to its documented
  // error codes (partial: a malformed parentId is 400, not 404)
  it.each(['parentId=produce', 'parentId=1', 'parentId=a&parentId=b'])('rejects %s with 400 VALIDATION_ERROR', async (qs) => {
    const db = emptyDb();
    const res = await request(createApp(db)).get(`/categories?${qs}`);

    expect(res.status).toBe(400);
    expect(res.body).toEqual(VALIDATION('parentId'));
    expect(db.query).not.toHaveBeenCalled();
  });

  // STP TC-SRCH-004 (FR-2.3): Verify an unknown id returns 404 (partial: a
  // malformed categoryId is treated as unknown without querying the
  // database, PS ICD §8.3)
  it('returns 404 RESOURCE_NOT_FOUND for a malformed categoryId', async () => {
    const db = emptyDb();
    const res = await request(createApp(db)).get('/categories/produce');

    expect(res.status).toBe(404);
    expect(res.body).toEqual(NOT_FOUND);
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('public catalog routes ignore Authorization (PS ICD §4.4)', () => {
  // STP TC-SRCH-012 (FR-2.9) / TC-SRCH-004 (FR-2.3) / TC-SRCH-008 (FR-2.5):
  // guests and registered users get the same result (partial: an invalid or
  // expired token is neither verified nor rejected)
  it.each(['/products/featured', '/categories', '/products/bananas', '/categories/produce'])(
    '%s answers the same with a malformed, an expired, or no token',
    async (path) => {
      const guest = await request(createApp(emptyDb())).get(path);
      for (const token of ['not-a-jwt', signTestAccessToken('shopper', { expiresInSeconds: -60 })]) {
        const res = await request(createApp(emptyDb())).get(path).set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(guest.status);
        expect(res.body).toEqual(guest.body);
      }
    },
  );
});
