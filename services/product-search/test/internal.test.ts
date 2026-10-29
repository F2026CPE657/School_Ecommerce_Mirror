import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { dbUp, signTestAccessToken } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';

// Product Search internal endpoint PCAT-INT-01. Covers STP v1.1 §13.5
// TC-INT-008 and TC-INT-010, both partial (docs/stp.md §13.5).

const KEY = 'test-internal-key';
const PRODUCT_ID = '00000000-0000-4000-b000-000000000008';
const CHEDDAR = {
  id: PRODUCT_ID,
  sku: 'PRD-0008',
  name: 'Sharp Cheddar Cheese',
  price: '4.99',
  inventoryCount: 40,
  availability: 'IN_STOCK',
};

function app(db = dbUp([CHEDDAR])) {
  return createApp(db, { internalApiKey: KEY });
}

describe('GET /internal/products/{productId} (PCAT-INT-01)', () => {
  // STP TC-INT-010 (SRS §3.1.4): Verify interfaces conform to their documented
  // response schemas (partial: PCAT-INT-01 200 body)
  it("returns the product's current price and stock", async () => {
    const db = dbUp([CHEDDAR]);

    const res = await request(app(db)).get(`/internal/products/${PRODUCT_ID}`).set('X-Internal-Key', KEY);

    expect(res.status).toBe(200);
    expect(res.body).toEqual(CHEDDAR);
    const [sql, values] = vi.mocked(db.query).mock.calls[0] ?? [];
    expect(sql).toContain('inventory_count AS "inventoryCount"');
    expect(values).toEqual([PRODUCT_ID]);
  });

  // STP TC-INT-010 (SRS §3.1.4): Verify interfaces conform to their documented
  // error codes (partial: PCAT-INT-01 404 RESOURCE_NOT_FOUND)
  it('returns 404 RESOURCE_NOT_FOUND for a product that does not exist', async () => {
    const res = await request(app(dbUp([])))
      .get(`/internal/products/${PRODUCT_ID}`)
      .set('X-Internal-Key', KEY);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('RESOURCE_NOT_FOUND');
  });

  // STP TC-INT-010 (SRS §3.1.4): Verify interfaces conform to their documented
  // error codes (partial: a malformed productId is an unknown identifier,
  // 404 RESOURCE_NOT_FOUND without a database query, PS ICD §8.3)
  it('returns 404 for a product ID that is not a UUID, without querying', async () => {
    const db = dbUp([CHEDDAR]);

    const res = await request(app(db)).get('/internal/products/cheddar').set('X-Internal-Key', KEY);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('RESOURCE_NOT_FOUND');
    expect(db.query).not.toHaveBeenCalled();
  });

  // STP TC-INT-008 (SRS §3.1.4, §3.6.3): Verify internal endpoints reject a
  // missing or wrong X-Internal-Key header with 401 UNAUTHORIZED, and that
  // PCAT-INT-01 accepts the X-Internal-Key header alone. (partial: PCAT-INT-01
  // only, with no DB access on rejection; Gateway reachability is tested in the
  // Gateway)
  it.each([
    ['no X-Internal-Key', {}],
    ['a wrong X-Internal-Key', { 'X-Internal-Key': 'not-the-key' }],
    ['a customer access token instead of the key', { Authorization: `Bearer ${signTestAccessToken('user-1')}` }],
  ])('returns 401 UNAUTHORIZED for %s', async (_what, headers: Record<string, string>) => {
    const db = dbUp([CHEDDAR]);

    const res = await request(app(db)).get(`/internal/products/${PRODUCT_ID}`).set(headers);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    expect(db.query).not.toHaveBeenCalled();
  });

  it('accepts the key alone, from any caller, with no customer credential', async () => {
    const res = await request(app()).get(`/internal/products/${PRODUCT_ID}`).set('X-Internal-Key', KEY);

    expect(res.status).toBe(200);
  });

  // Fails closed when no internal key is configured. Not an STP v1.1 test case.
  it('returns 401 for every request when INTERNAL_API_KEY is not configured', async () => {
    const res = await request(createApp(dbUp([CHEDDAR])))
      .get(`/internal/products/${PRODUCT_ID}`)
      .set('X-Internal-Key', KEY);

    expect(res.status).toBe(401);
  });
});
