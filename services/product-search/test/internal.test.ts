import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { signServiceToken } from '@ecommerce/shared';
import { dbUp } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';

const SECRET = 'test-service-secret';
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
  return createApp(db, { serviceJwtSecret: SECRET });
}

function cartAuth(caller = 'cart', secret = SECRET): string {
  return `Bearer ${signServiceToken(secret, caller)}`;
}

describe('GET /internal/products/{productId} (PCAT-INT-01)', () => {
  it("returns the product's current price and stock", async () => {
    const db = dbUp([CHEDDAR]);

    const res = await request(app(db)).get(`/internal/products/${PRODUCT_ID}`).set('Authorization', cartAuth());

    expect(res.status).toBe(200);
    expect(res.body).toEqual(CHEDDAR);
    const [sql, values] = vi.mocked(db.query).mock.calls[0] ?? [];
    expect(sql).toContain('inventory_count AS "inventoryCount"');
    expect(values).toEqual([PRODUCT_ID]);
  });

  it('returns 404 RESOURCE_NOT_FOUND for a product that does not exist', async () => {
    const res = await request(app(dbUp([])))
      .get(`/internal/products/${PRODUCT_ID}`)
      .set('Authorization', cartAuth());

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('RESOURCE_NOT_FOUND');
  });

  it('returns 404 for a product ID that is not a UUID, without querying', async () => {
    const db = dbUp([CHEDDAR]);

    const res = await request(app(db)).get('/internal/products/cheddar').set('Authorization', cartAuth());

    expect(res.status).toBe(404);
    expect(db.query).not.toHaveBeenCalled();
  });

  it.each([
    ['no token', undefined],
    ['a token for a service other than Cart', cartAuth('checkout')],
    ['a wrongly signed token', cartAuth('cart', 'not-the-secret')],
  ])('returns 401 UNAUTHORIZED for %s', async (_what, header) => {
    const db = dbUp([CHEDDAR]);
    const req = request(app(db)).get(`/internal/products/${PRODUCT_ID}`);
    if (header) req.set('Authorization', header);

    const res = await req;

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    expect(db.query).not.toHaveBeenCalled();
  });

  it('returns 401 for every request when SERVICE_JWT_SECRET is not configured', async () => {
    const res = await request(createApp(dbUp([CHEDDAR])))
      .get(`/internal/products/${PRODUCT_ID}`)
      .set('Authorization', cartAuth());

    expect(res.status).toBe(401);
  });
});
