import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import type { Db } from '@ecommerce/shared';
import { dbDown, signTestAccessToken } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';
import { buildSearchSql, parseProductSearch } from '../src/products.ts';

// Product search (GET /products) with a stubbed database: validation,
// pagination arithmetic, and how filters become SQL parameters. Covers STP
// v1.1 §13.2 Product Search (TC-SRCH-001..003, 005..007, 009..011, 013, 014, mostly
// partial here; search.db.test.ts runs the same requests against the real
// schema) plus partial TC-INT-006, TC-INT-010 and TC-SEC-005 (docs/stp.md
// §13.2, §13.5, §13.8).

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
  // STP TC-SRCH-009 (FR-2.6): Verify search and browse results are paginated
  // with the page, pageSize, totalItems, and totalPages envelope (partial:
  // browse results)
  it('returns a page of products with pagination metadata', async () => {
    const res = await request(createApp(catalogDb([BANANAS], 137))).get('/products');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [BANANAS], page: 1, pageSize: 20, totalItems: 137, totalPages: 7 });
  });

  // STP TC-SRCH-009 (FR-2.6): Verify search results are paginated with the
  // envelope (partial: empty search result; totalPages is 0 when totalItems
  // is 0, PS ICD Table 5-5)
  it('returns an empty page with totalPages 0 when nothing matches', async () => {
    const res = await request(createApp(catalogDb([]))).get('/products?query=xyzzy');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], page: 1, pageSize: 20, totalItems: 0, totalPages: 0 });
  });

  // STP TC-SRCH-010 (FR-2.7): Verify subsequent pages can be requested (partial:
  // page 3 maps to the right LIMIT/OFFSET; overlap is checked in
  // search.db.test.ts)
  //
  // STP TC-SRCH-011 (FR-2.8): Verify pageSize from 1 to 100 is honored (partial:
  // pageSize 10)
  it('turns page and pageSize into LIMIT and OFFSET', async () => {
    const db = catalogDb([BANANAS], 45);
    const res = await request(createApp(db)).get('/products?page=3&pageSize=10');

    expect(res.body).toMatchObject({ page: 3, pageSize: 10, totalItems: 45, totalPages: 5 });
    const [sql, values] = queryCall(db, 'page');
    expect(sql).toMatch(/LIMIT \$1 OFFSET \$2/);
    expect(values).toEqual([10, 20]);
  });

  // STP TC-SRCH-010 (FR-2.7): Verify a page beyond totalPages returns 200
  // with an empty list (PS ICD PCAT-EXT-01, Table 5-5)
  it('returns 200 with an empty items array for a page beyond totalPages', async () => {
    const db = catalogDb([], 11);
    const res = await request(createApp(db)).get('/products?page=99&pageSize=20');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], page: 99, pageSize: 20, totalItems: 11, totalPages: 1 });
    expect(queryCall(db, 'page')[1]).toEqual([20, 1960]);
  });

  // STP TC-SRCH-001 (FR-2.1): Verify text search works for both guests (no
  // token) and registered users (partial: any Authorization header, valid or
  // not, is ignored and gives the same result, PS ICD §4.4)
  it.each([
    ['no Authorization header', {}],
    ['a valid access token', { Authorization: `Bearer ${signTestAccessToken('shopper')}` }],
    ['a malformed token', { Authorization: 'Bearer not-a-jwt' }],
    ['an expired token', { Authorization: `Bearer ${signTestAccessToken('shopper', { expiresInSeconds: -60 })}` }],
  ])('ignores the Authorization header (%s)', async (_what, headers: Record<string, string>) => {
    const res = await request(createApp(catalogDb([BANANAS]))).get('/products?query=banana').set(headers);

    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([BANANAS]);
  });

  // STP TC-SEC-005 (SRS §3.6.3): Verify parameterized queries mitigate SQL
  // injection (partial: GET /products filters only)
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

  // STP TC-SRCH-009 (FR-2.6): Verify the totalItems envelope (partial:
  // totalItems is counted with the same filters as the page)
  it('runs the same filters for the count as for the page', async () => {
    const db = catalogDb();
    await request(createApp(db)).get('/products?brand=Oatly&priceMax=5.00');

    expect(queryCall(db, 'count')[1]).toEqual(['5.00', 'Oatly']);
    expect(queryCall(db, 'page')[1]).toEqual(['5.00', 'Oatly', 20, 0]);
  });

  // STP TC-INT-006 (SRS §3.1.3, §3.4): Verify that after a transient
  // connectivity loss requests return 503 SERVICE_UNAVAILABLE with no partial
  // writes until reconnection. (partial: a request with the database
  // unreachable returns the 503 envelope)
  it('returns 503 SERVICE_UNAVAILABLE when the database is unreachable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await request(createApp(dbDown())).get('/products');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      error: { code: 'SERVICE_UNAVAILABLE', message: 'Service temporarily unavailable.', details: {} },
    });
  });

  describe('validation', () => {
    // STP TC-SRCH-007 (FR-2.4): Verify priceMin greater than priceMax, or a
    // malformed category id, returns 400 VALIDATION_ERROR.
    //
    // STP TC-SRCH-011 (FR-2.8): Verify 0 or 101 pageSize returns 400
    // VALIDATION_ERROR (partial: rejection clause only).
    //
    // STP TC-INT-010 (SRS §3.1.4): Verify PCAT-EXT-01 conforms to its
    // documented error codes (partial: the other 400 rows of PS ICD
    // PCAT-EXT-01 -- page < 1, priceMin/priceMax not matching
    // ^\d+(\.\d{1,2})?$ -- plus a non-integer page/pageSize, a page too large
    // to echo exactly, and a repeated parameter).
    it.each([
      ['pageSize over 100', 'pageSize=101', 'pageSize'],
      ['pageSize under 1', 'pageSize=0', 'pageSize'],
      ['page under 1', 'page=0', 'page'],
      ['a non-integer page', 'page=abc', 'page'],
      ['a fractional pageSize', 'pageSize=2.5', 'pageSize'],
      ['priceMin greater than priceMax', 'priceMin=5.00&priceMax=1.00', 'priceMin'],
      ['a page too large to be an exact integer', 'page=9007199254740992', 'page'],
      ['a price with three fractional digits', 'priceMin=4.999', 'priceMin'],
      ['a price ending in a decimal point', 'priceMin=4.', 'priceMin'],
      ['a price with no integer part', 'priceMax=.5', 'priceMax'],
      ['a non-numeric price', 'priceMax=cheap', 'priceMax'],
      ['a price in exponent form', 'priceMin=1e2', 'priceMin'],
      ['a negative price', 'priceMax=-1.00', 'priceMax'],
      ['priceMin greater than priceMax in mixed forms', 'priceMin=5&priceMax=4.99', 'priceMin'],
      ['a malformed category UUID', 'category=produce', 'category'],
      ['a repeated parameter', 'brand=a&brand=b', 'brand'],
      // STP TC-SRCH-014 (FR-2.10): Verify relevance without query or an
      // unknown sort value returns 400.
      ['sort=relevance without a query', 'sort=relevance', 'sort'],
      ['an unknown sort value', 'query=milk&sort=cheapest', 'sort'],
      ['a sort value in the wrong case', 'sort=PRICE_ASC', 'sort'],
    ])('rejects %s with 400 VALIDATION_ERROR', async (_label, qs, parameter) => {
      const db = catalogDb();
      const res = await request(createApp(db)).get(`/products?${qs}`);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: { code: 'VALIDATION_ERROR', message: expect.any(String), details: { parameter } },
      });
      expect(db.query).not.toHaveBeenCalled();
    });

    // STP TC-SRCH-011 (FR-2.8): Verify pageSize from 1 to 100 is honored
    // (partial: pageSize 100 accepted)
    it('accepts page 1 and pageSize 100 (the bounds)', async () => {
      const res = await request(createApp(catalogDb())).get('/products?page=1&pageSize=100');

      expect(res.status).toBe(200);
    });

    // STP TC-INT-010 (SRS §3.1.4): Verify PCAT-EXT-01 accepts priceMin /
    // priceMax per its documented pattern ^\d+(\.\d{1,2})?$ (partial: valid
    // forms are passed through unchanged)
    it.each(['4', '4.5', '4.99', '0', '0.00', '1000'])('accepts priceMin=%s', async (price) => {
      const db = catalogDb();
      const res = await request(createApp(db)).get(`/products?priceMin=${price}`);

      expect(res.status).toBe(200);
      expect(queryCall(db, 'page')[1]).toEqual([price, 20, 0]);
    });

    // Accepts an equal price range. Not an STP v1.1 test case.
    it('accepts priceMin equal to priceMax', async () => {
      const res = await request(createApp(catalogDb())).get('/products?priceMin=3.49&priceMax=3.49');

      expect(res.status).toBe(200);
    });
  });
});

// Query-parameter defaults and empty-value handling. Not an STP v1.1 test
// case.
describe('parseProductSearch', () => {
  it('defaults to page 1 of 20 with no filters', () => {
    expect(parseProductSearch({})).toEqual({ sort: 'name_asc', page: 1, pageSize: 20 });
  });

  it('treats empty parameters as absent', () => {
    expect(parseProductSearch({ query: '', brand: '', sort: '', page: '' })).toEqual({ sort: 'name_asc', page: 1, pageSize: 20 });
  });
});

describe('buildSearchSql', () => {
  // STP TC-SRCH-014 (FR-2.10): Verify name_asc is the default sort without
  // query (partial: at the SQL level; results in search.db.test.ts)
  it('has no WHERE clause and sorts by name, then id, by default', () => {
    expect(buildSearchSql(parseProductSearch({}))).toEqual({ where: '', orderBy: 'p.name, p.id', values: [] });
  });

  // STP TC-SRCH-013 (FR-2.10): Verify each sort order (partial: the ORDER BY
  // each produces; every order, relevance included, ends with p.id so ties
  // are stable across pages)
  it.each([
    ['price_asc', 'p.price, p.id'],
    ['price_desc', 'p.price DESC, p.id'],
    ['name_asc', 'p.name, p.id'],
    ['name_desc', 'p.name DESC, p.id'],
    ['relevance', 'greatest(word_similarity($1, p.name), word_similarity($1, p.description)) DESC, p.id'],
  ] as const)('orders sort=%s by %s', (sort, orderBy) => {
    expect(buildSearchSql({ query: 'milk', sort, page: 1, pageSize: 20 }).orderBy).toBe(orderBy);
  });

  // STP TC-SRCH-001 (FR-2.1): Verify text search matches product names and
  // descriptions (partial: generated SQL only; guest/registered not exercised)
  //
  // STP TC-SRCH-002 / TC-SRCH-003 (FR-2.2): Verify fuzzy matching for misspelled
  // and partial terms (partial: trigram word-similarity matching is used;
  // actual results are not checked)
  //
  // STP TC-SRCH-014 (FR-2.10): Verify relevance is the default sort when query
  // is present (partial: this clause only)
  it('fuzzy-matches the query against name and description, best match first', () => {
    const { where, orderBy, values } = buildSearchSql(parseProductSearch({ query: 'banana' }));

    expect(where).toBe('WHERE ($1 <% p.name OR $1 <% p.description)');
    expect(orderBy).toBe('greatest(word_similarity($1, p.name), word_similarity($1, p.description)) DESC, p.id');
    expect(values).toEqual(['banana']);
  });

  // STP TC-SRCH-005 (FR-2.3): Verify filtering by a parent category also
  // returns products in its descendant categories (partial: recursive category
  // SQL is generated; results are not checked)
  it('includes descendant categories', () => {
    const { where } = buildSearchSql({ category: CATEGORY_ID, sort: 'name_asc', page: 1, pageSize: 20 });

    expect(where).toContain('WITH RECURSIVE');
    expect(where).toContain('c.parent_category_id = tree.id');
  });

  // STP TC-SRCH-006 (FR-2.4): Verify category, price range, and brand filters
  // are combined with logical AND (partial: price range and brand only, at the
  // SQL level)
  it('combines filters with AND, and matches brand case-insensitively', () => {
    const { where } = buildSearchSql({ priceMin: '1.00', priceMax: '5.00', brand: 'oatly', sort: 'name_asc', page: 1, pageSize: 20 });

    expect(where).toBe('WHERE p.price >= $1 AND p.price <= $2 AND lower(p.brand) = lower($3)');
  });
});
