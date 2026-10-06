import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import type { Db } from '@ecommerce/shared';
import { dbDown } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';
import { buildSearchSql, parseProductSearch } from '../src/products.ts';

const BANANAS = {
  id: '00000000-0000-4000-b000-000000000001',
  sku: 'PRD-0001',
  name: 'Organic Bananas',
  price: '0.69',
  brand: 'FreshFarms',
  primaryImageUrl: '/images/products/prd-0001-1.jpg',
  availability: 'IN_STOCK',
};

const CATEGORY_ID = '00000000-0000-4000-a000-000000000001';

/**
 * A database for GET /products: the count query answers `totalItems`, the page
 * query answers `items`.
 */
function catalogDb(items: unknown[] = [], totalItems = items.length) {
  const query = vi.fn(async (text: string, _values?: unknown[]) => ({
    rows: text.includes('count(*)') ? [{ total: totalItems }] : items,
  }));
  return { query } satisfies Db;
}

/** The [sql, values] of the count query, or of the page query. */
function queryCall(db: ReturnType<typeof catalogDb>, which: 'count' | 'page'): [string, unknown[]?] {
  const call = db.query.mock.calls.find(([text]) => text.includes('count(*)') === (which === 'count'));
  if (!call) throw new Error(`${which} query was not run`);
  return call;
}

describe('GET /products', () => {
  it('returns a page of products with pagination metadata', async () => {
    const res = await request(createApp(catalogDb([BANANAS], 137))).get('/products');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [BANANAS], page: 1, pageSize: 20, totalItems: 137, totalPages: 7 });
  });

  it('returns an empty page when nothing matches', async () => {
    const res = await request(createApp(catalogDb([]))).get('/products?query=xyzzy');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], page: 1, pageSize: 20, totalItems: 0, totalPages: 0 });
  });

  it('turns page and pageSize into LIMIT and OFFSET', async () => {
    const db = catalogDb([BANANAS], 45);
    const res = await request(createApp(db)).get('/products?page=3&pageSize=10');

    expect(res.body).toMatchObject({ page: 3, pageSize: 10, totalItems: 45, totalPages: 5 });
    const [sql, values] = queryCall(db, 'page');
    expect(sql).toMatch(/LIMIT \$1 OFFSET \$2/);
    expect(values).toEqual([10, 20]);
  });

  it('passes every filter to the database as a parameter, never in the SQL text', async () => {
    const db = catalogDb();
    await request(createApp(db)).get('/products').query({
      query: "milk'; DROP TABLE products; --",
      category: CATEGORY_ID,
      priceMin: '1.00',
      priceMax: '5.00',
      brand: 'DairyPure',
    });

    const [sql, values] = queryCall(db, 'page');
    expect(sql).not.toContain('DROP TABLE');
    expect(values).toEqual(["milk'; DROP TABLE products; --", CATEGORY_ID, '1.00', '5.00', 'DairyPure', 20, 0]);
  });

  it('runs the same filters for the count as for the page', async () => {
    const db = catalogDb();
    await request(createApp(db)).get('/products?brand=Oatly&priceMax=5.00');

    expect(queryCall(db, 'count')[1]).toEqual(['5.00', 'Oatly']);
    expect(queryCall(db, 'page')[1]).toEqual(['5.00', 'Oatly', 20, 0]);
  });

  it('returns 500 when the database is unreachable', async () => {
    const res = await request(createApp(dbDown())).get('/products');

    expect(res.status).toBe(500);
  });

  describe('validation', () => {
    it.each([
      ['pageSize over 100', 'pageSize=101', 'pageSize'],
      ['pageSize under 1', 'pageSize=0', 'pageSize'],
      ['page under 1', 'page=0', 'page'],
      ['a non-integer page', 'page=abc', 'page'],
      ['a fractional pageSize', 'pageSize=2.5', 'pageSize'],
      ['priceMin greater than priceMax', 'priceMin=5.00&priceMax=1.00', 'priceMin'],
      ['a price without two decimals', 'priceMin=5', 'priceMin'],
      ['a negative price', 'priceMax=-1.00', 'priceMax'],
      ['a malformed category UUID', 'category=produce', 'category'],
      ['a repeated parameter', 'brand=a&brand=b', 'brand'],
    ])('rejects %s with 400 VALIDATION_ERROR', async (_label, qs, parameter) => {
      const db = catalogDb();
      const res = await request(createApp(db)).get(`/products?${qs}`);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: { code: 'VALIDATION_ERROR', message: expect.any(String), details: { parameter } },
      });
      expect(db.query).not.toHaveBeenCalled();
    });

    it('accepts page 1 and pageSize 100 (the bounds)', async () => {
      const res = await request(createApp(catalogDb())).get('/products?page=1&pageSize=100');

      expect(res.status).toBe(200);
    });

    it('accepts priceMin equal to priceMax', async () => {
      const res = await request(createApp(catalogDb())).get('/products?priceMin=3.49&priceMax=3.49');

      expect(res.status).toBe(200);
    });
  });
});

describe('parseProductSearch', () => {
  it('defaults to page 1 of 20 with no filters', () => {
    expect(parseProductSearch({})).toEqual({ page: 1, pageSize: 20 });
  });

  it('treats empty parameters as absent', () => {
    expect(parseProductSearch({ query: '', brand: '', page: '' })).toEqual({ page: 1, pageSize: 20 });
  });
});

describe('buildSearchSql', () => {
  it('has no WHERE clause and sorts by name when there are no filters', () => {
    expect(buildSearchSql({ page: 1, pageSize: 20 })).toEqual({ where: '', orderBy: 'p.name, p.id', values: [] });
  });

  it('fuzzy-matches the query against name and description, best match first', () => {
    const { where, orderBy, values } = buildSearchSql({ query: 'banana', page: 1, pageSize: 20 });

    expect(where).toBe('WHERE ($1 <% p.name OR $1 <% p.description)');
    expect(orderBy).toMatch(/^greatest\(word_similarity\(\$1, p\.name\), word_similarity\(\$1, p\.description\)\) DESC/);
    expect(values).toEqual(['banana']);
  });

  it('includes descendant categories', () => {
    const { where } = buildSearchSql({ category: CATEGORY_ID, page: 1, pageSize: 20 });

    expect(where).toContain('WITH RECURSIVE');
    expect(where).toContain('c.parent_category_id = tree.id');
  });

  it('combines filters with AND, and matches brand case-insensitively', () => {
    const { where } = buildSearchSql({ priceMin: '1.00', priceMax: '5.00', brand: 'oatly', page: 1, pageSize: 20 });

    expect(where).toBe('WHERE p.price >= $1 AND p.price <= $2 AND lower(p.brand) = lower($3)');
  });
});
