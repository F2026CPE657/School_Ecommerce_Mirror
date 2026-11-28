import type { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_INTERNAL_API_KEY, createMigratedPGlite, signTestAccessToken } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';
import { buildSearchQueries, parseProductSearch } from '../src/products.ts';
import { MIGRATIONS_DIR, SCHEMA } from '../src/schema.ts';

// Every route -- GET /products (PCAT-EXT-01) with each sort order,
// GET /products/{productId} (PCAT-EXT-02), GET /categories (PCAT-EXT-03),
// GET /categories/{categoryId} (PCAT-EXT-04), GET /products/featured
// (PCAT-EXT-05), and GET /internal/products/{productId} (PCAT-INT-01) -- runs
// against the real search schema and sample catalog (migrations 001, 002) in
// PGlite, so the generated SQL -- fuzzy matching, the recursive category
// filter, price bounds, sorting with id tiebreaks, pagination, and the
// primary-image subquery -- is exercised, not just built; EXPLAIN shows the
// queries can use the §4.2.1 indexes. Covers STP v1.1 TC-SRCH-001, 002, 004,
// 005, 006, 008 to 014, 016, TC-INT-008 and TC-INT-010 (docs/stp.md §13.2,
// §13.5), partial where noted.

const PRODUCE = '00000000-0000-4000-a000-000000000001';
const DAIRY = '00000000-0000-4000-a000-000000000004';
const BANANAS_ID = '00000000-0000-4000-b000-000000000001';
const STRAWBERRIES_ID = '00000000-0000-4000-b000-000000000003';
// Sharp Cheddar Cheese: in stock, and the sample catalog has no photo for it.
const CHEDDAR_ID = '00000000-0000-4000-b000-000000000008';

let db: PGlite;

beforeAll(async () => {
  db = await createMigratedPGlite([{ schema: SCHEMA, dir: MIGRATIONS_DIR }]);
  // These tests describe migration 002's sample catalog (11 products, 7
  // categories). Later migrations (003_more_products, ...) add to the catalog;
  // their rows are removed here so the expectations below stay fixed. They
  // continue 002's numbering, so anything past PRD-0011 / category 7 is theirs.
  await db.exec(`
    DELETE FROM products WHERE sku > 'PRD-0011';
    DELETE FROM categories WHERE id > '00000000-0000-4000-a000-000000000007' AND parent_category_id IS NOT NULL;
    DELETE FROM categories WHERE id > '00000000-0000-4000-a000-000000000007';
  `);
  // The deployed database's fuzziness (.devcontainer/initdb.sql).
  await db.exec('SET pg_trgm.word_similarity_threshold = 0.5');
}, 60_000);

afterAll(async () => {
  await db.close();
});

function app() {
  return createApp(db, { internalApiKey: TEST_INTERNAL_API_KEY });
}

async function names(qs: string): Promise<string[]> {
  const res = await request(app()).get(`/products?${qs}`);
  expect(res.status).toBe(200);
  return (res.body.items as { name: string }[]).map((p) => p.name);
}

describe('GET /products against the sample catalog (PCAT-EXT-01)', () => {
  // STP TC-SRCH-001 (FR-2.1): Verify text search matches product names and
  // descriptions, for both guests (no token) and registered users.
  it('matches names and descriptions, the same with or without a token', async () => {
    expect(await names('query=banana')).toEqual(expect.arrayContaining(['Organic Bananas', 'Banana Nut Muffins']));
    expect((await names('query=gallon')).sort()).toEqual(['Oat Milk', 'Whole Milk']);

    const guest = await request(app()).get('/products?query=banana');
    const registered = await request(app())
      .get('/products?query=banana')
      .set('Authorization', `Bearer ${signTestAccessToken('shopper')}`);
    expect(registered.status).toBe(200);
    expect(registered.body).toEqual(guest.body);
  });

  // STP TC-SRCH-002 (FR-2.2): Verify fuzzy matching returns the intended
  // products for queries with minor misspellings (partial: one misspelling).
  it('tolerates a misspelling', async () => {
    expect(await names('query=mozarela')).toEqual(['Fresh Mozzarella']);
  });

  // STP TC-SRCH-005 (FR-2.3): Verify filtering by a parent category also
  // returns products in its descendant categories.
  it('includes products in descendant categories', async () => {
    expect(await names(`category=${PRODUCE}`)).toEqual([
      'Baby Carrots',
      'Broccoli Crowns',
      'Honeycrisp Apples',
      'Organic Bananas',
      'Strawberries',
    ]);
  });

  // STP TC-SRCH-006 (FR-2.4): Verify category, price range, and brand filters
  // can be applied together and are combined with logical AND.
  it('combines category, price range, and brand with AND', async () => {
    expect(await names(`category=${DAIRY}&priceMax=4.50`)).toEqual(['Oat Milk', 'Whole Milk']);
    expect(await names(`category=${DAIRY}&priceMin=3.5&priceMax=4.5&brand=oatly`)).toEqual(['Oat Milk']);
    expect(await names(`category=${DAIRY}&priceMax=4.50&brand=Tillamook`)).toEqual([]);
  });

  // STP TC-INT-010 (SRS §3.1.4): Verify PCAT-EXT-01 conforms to its documented
  // request schema (partial: priceMin / priceMax given without two fractional
  // digits filter the same as their two-digit forms)
  it('filters by whole-number and one-digit price bounds', async () => {
    expect(await names('priceMin=3&priceMax=5')).toEqual(await names('priceMin=3.00&priceMax=5.00'));
    expect(await names('priceMin=3&priceMax=5')).toEqual(['Oat Milk', 'Sharp Cheddar Cheese', 'Strawberries', 'Whole Milk']);
  });

  // STP TC-SRCH-009 (FR-2.6): Verify search and browse results are paginated
  // with the page, pageSize, totalItems, and totalPages envelope; totalPages is
  // 0 when nothing matches (PS ICD Table 5-5).
  it('wraps results in the pagination envelope', async () => {
    const browse = await request(app()).get('/products?pageSize=4');
    expect(browse.body).toMatchObject({ page: 1, pageSize: 4, totalItems: 11, totalPages: 3 });
    expect(browse.body.items).toHaveLength(4);

    const none = await request(app()).get('/products?query=xyzzy');
    expect(none.status).toBe(200);
    expect(none.body).toEqual({ items: [], page: 1, pageSize: 20, totalItems: 0, totalPages: 0 });
  });

  // STP TC-SRCH-010 (FR-2.7): Verify subsequent pages can be requested,
  // contain no overlapping or missing items, and that a page beyond totalPages
  // returns 200 with an empty list.
  it('pages through every product exactly once, then returns empty pages', async () => {
    const seen: string[] = [];
    for (let page = 1; page <= 6; page++) {
      const res = await request(app()).get(`/products?pageSize=2&page=${page}`);
      expect(res.body).toMatchObject({ page, pageSize: 2, totalItems: 11, totalPages: 6 });
      seen.push(...(res.body.items as { id: string }[]).map((p) => p.id));
    }
    const all = await request(app()).get('/products?pageSize=100');
    expect(seen).toEqual((all.body.items as { id: string }[]).map((p) => p.id));
    expect(new Set(seen).size).toBe(11);

    const beyond = await request(app()).get('/products?pageSize=2&page=7');
    expect(beyond.status).toBe(200);
    expect(beyond.body).toEqual({ items: [], page: 7, pageSize: 2, totalItems: 11, totalPages: 6 });
  });

  // STP TC-SRCH-011 (FR-2.8): Verify pageSize from 1 to 100 is honored
  // (partial: the bounds 1 and 100).
  it.each([
    [1, 1],
    [100, 11],
  ])('honors pageSize=%i', async (pageSize, expected) => {
    const res = await request(app()).get(`/products?pageSize=${pageSize}`);
    expect(res.body).toMatchObject({ pageSize, totalItems: 11, totalPages: Math.ceil(11 / pageSize) });
    expect(res.body.items).toHaveLength(expected);
  });

  // STP TC-INT-010 (SRS §3.1.4): Verify PCAT-EXT-01 conforms to its documented
  // response schema (partial: every Table 5-1 field, availability from
  // inventory, and a null primaryImageUrl for a product with no images)
  it('returns Table 5-1 product summaries', async () => {
    const res = await request(app()).get(`/products?category=${PRODUCE}&brand=BerryGood`);
    expect(res.body.items).toEqual([
      {
        id: STRAWBERRIES_ID,
        sku: 'PRD-0003',
        name: 'Strawberries',
        price: '3.99',
        brand: 'BerryGood',
        primaryImageUrl: '/images/products/strawberry.jpeg',
        availability: 'OUT_OF_STOCK',
      },
    ]);
    const cheddar = await request(app()).get('/products?brand=Tillamook');
    expect(cheddar.body.items).toEqual([expect.objectContaining({ id: CHEDDAR_ID, primaryImageUrl: null })]);
    const bananas = await request(app()).get('/products?brand=FreshFarms&priceMax=1');
    expect(bananas.body.items[0]).toMatchObject({
      id: BANANAS_ID,
      primaryImageUrl: '/images/products/banana.jpeg',
      availability: 'IN_STOCK',
    });
  });
});

describe('primaryImageUrl (PS ICD Tables 5-1, 5-4)', () => {
  const CATEGORY = '00000000-0000-4000-a000-0000000000f1';
  const product = (n: number) => `00000000-0000-4000-b000-0000000000f${n}`;

  beforeAll(async () => {
    await db.query(`INSERT INTO categories (id, name) VALUES ($1, 'Primary image test')`, [CATEGORY]);
    for (const n of [1, 2, 3]) {
      await db.query(
        `INSERT INTO products (id, sku, name, price, brand, category_id) VALUES ($1, $2, $3, 1, 'ImageTest', $4)`,
        [product(n), `IMG-${n}`, `Image test ${n}`, CATEGORY],
      );
    }
    // 1: lowest sort_order wins regardless of insertion order or id.
    await db.query(
      `INSERT INTO product_images (id, product_id, url, sort_order) VALUES
         ('00000000-0000-4000-c000-000000000001', $1, '/second.jpg', 5),
         ('00000000-0000-4000-c000-000000000009', $1, '/first.jpg', 2)`,
      [product(1)],
    );
    // 2: a sort_order tie goes to the lower image id.
    await db.query(
      `INSERT INTO product_images (id, product_id, url, sort_order) VALUES
         ('00000000-0000-4000-c000-00000000000b', $1, '/tie-b.jpg', 0),
         ('00000000-0000-4000-c000-00000000000a', $1, '/tie-a.jpg', 0)`,
      [product(2)],
    );
    // 3: no images.
  });

  afterAll(async () => {
    await db.query(`DELETE FROM products WHERE category_id = $1`, [CATEGORY]);
    await db.query(`DELETE FROM categories WHERE id = $1`, [CATEGORY]);
  });

  // STP TC-INT-010 (SRS §3.1.4): Verify PCAT-EXT-01 conforms to its documented
  // response schema (partial: primaryImageUrl is the image with the lowest
  // sort_order, ties by id, null when the product has none)
  it('is the lowest sort_order image, ties by id, else null', async () => {
    const res = await request(app()).get(`/products?category=${CATEGORY}`);

    expect(res.body.items.map((p: { name: string; primaryImageUrl: string | null }) => [p.name, p.primaryImageUrl])).toEqual([
      ['Image test 1', '/first.jpg'],
      ['Image test 2', '/tie-a.jpg'],
      ['Image test 3', null],
    ]);
  });
});

describe('GET /internal/products/{productId} against the sample catalog (PCAT-INT-01)', () => {
  // STP TC-INT-010 (SRS §3.1.4): Verify PCAT-INT-01 conforms to its documented
  // response schema and error codes (partial: 200 body for an in-stock and an
  // out-of-stock product; 404 RESOURCE_NOT_FOUND for an unknown or malformed
  // id, PS ICD §8.3)
  it('returns the documented body', async () => {
    const res = await request(app()).get(`/internal/products/${STRAWBERRIES_ID}`).set('X-Internal-Key', TEST_INTERNAL_API_KEY);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: STRAWBERRIES_ID,
      sku: 'PRD-0003',
      name: 'Strawberries',
      price: '3.99',
      inventoryCount: 0,
      availability: 'OUT_OF_STOCK',
    });
  });

  it.each([
    ['an unknown id', '00000000-0000-4000-b000-0000000000ff'],
    ['a malformed id', 'strawberries'],
    ['an id with trailing characters', `${STRAWBERRIES_ID}x`],
  ])('returns 404 RESOURCE_NOT_FOUND for %s', async (_what, id) => {
    const res = await request(app()).get(`/internal/products/${id}`).set('X-Internal-Key', TEST_INTERNAL_API_KEY);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'RESOURCE_NOT_FOUND', message: expect.any(String), details: {} } });
  });

  // STP TC-INT-008 (SRS §3.1.4, §3.6.3): Verify PCAT-INT-01 accepts the
  // X-Internal-Key header alone and ignores a forwarded customer credential
  // (partial: Gateway reachability is tested in the Gateway)
  it('accepts the key alone and ignores forwarded customer credentials', async () => {
    const res = await request(app())
      .get(`/internal/products/${BANANAS_ID}`)
      .set('X-Internal-Key', TEST_INTERNAL_API_KEY)
      .set('Authorization', 'Bearer not-a-jwt')
      .set('X-Cart-Session-Token', 'whatever');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: BANANAS_ID, inventoryCount: 150, availability: 'IN_STOCK' });
  });
});

const FRUITS = '00000000-0000-4000-a000-000000000002';
const VEGETABLES = '00000000-0000-4000-a000-000000000003';
const MILK = '00000000-0000-4000-a000-000000000005';
const CHEESE = '00000000-0000-4000-a000-000000000006';
const BAKERY = '00000000-0000-4000-a000-000000000007';

/** Every page of a search, pageSize at a time, concatenated (item names). */
async function allPages(qs: string, pageSize: number): Promise<string[]> {
  const first = await request(app()).get(`/products?${qs}&pageSize=${pageSize}&page=1`);
  expect(first.status).toBe(200);
  const seen = (first.body.items as { name: string }[]).map((p) => p.name);
  for (let page = 2; page <= first.body.totalPages; page++) {
    seen.push(...(await names(`${qs}&pageSize=${pageSize}&page=${page}`)));
  }
  return seen;
}

describe('sort on GET /products (PCAT-EXT-01, FR-2.10)', () => {
  const BY_PRICE = [
    'Organic Bananas',
    'Baby Carrots',
    'Broccoli Crowns',
    'Honeycrisp Apples',
    'Whole Milk',
    'Strawberries',
    'Oat Milk',
    'Sharp Cheddar Cheese',
    'Fresh Mozzarella',
    'Sourdough Bread',
    'Banana Nut Muffins',
  ];
  const BY_NAME = [
    'Baby Carrots',
    'Banana Nut Muffins',
    'Broccoli Crowns',
    'Fresh Mozzarella',
    'Honeycrisp Apples',
    'Oat Milk',
    'Organic Bananas',
    'Sharp Cheddar Cheese',
    'Sourdough Bread',
    'Strawberries',
    'Whole Milk',
  ];

  // STP TC-SRCH-013 (FR-2.10): Verify sort = price_asc, price_desc, name_asc,
  // and name_desc order results correctly, including across page boundaries.
  it.each([
    ['price_asc', BY_PRICE],
    ['price_desc', [...BY_PRICE].reverse()],
    ['name_asc', BY_NAME],
    ['name_desc', [...BY_NAME].reverse()],
  ])('orders sort=%s across pages', async (sort, expected) => {
    expect(await names(`sort=${sort}&pageSize=100`)).toEqual(expected);
    expect(await allPages(`sort=${sort}`, 3)).toEqual(expected);
  });

  // STP TC-SRCH-005 (FR-2.3): Verify filtering by a parent category also
  // returns products in its descendant categories (with a sort order applied)
  it('keeps descendant categories under a sort order', async () => {
    expect(await names(`category=${PRODUCE}&sort=price_desc`)).toEqual([
      'Strawberries',
      'Honeycrisp Apples',
      'Broccoli Crowns',
      'Baby Carrots',
      'Organic Bananas',
    ]);
  });

  // STP TC-SRCH-014 (FR-2.10): Verify relevance is the default sort when query
  // is present, name_asc is the default without query, and relevance without
  // query or an unknown sort value returns 400.
  it('defaults to relevance with a query and name_asc without one', async () => {
    const relevance = await names('query=banana&sort=relevance');
    expect(relevance).toEqual(expect.arrayContaining(['Organic Bananas', 'Banana Nut Muffins']));
    expect(await names('query=banana')).toEqual(relevance);
    expect(await names('pageSize=100')).toEqual(BY_NAME);

    for (const qs of ['sort=relevance', 'query=banana&sort=popularity']) {
      const res = await request(app()).get(`/products?${qs}`);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { parameter: 'sort' } });
    }
  });

  describe('ties', () => {
    const CATEGORY = '00000000-0000-4000-a000-0000000000e0';
    const id = (n: number) => `00000000-0000-4000-b000-0000000000e${n}`;

    beforeAll(async () => {
      await db.query(`INSERT INTO categories (id, name) VALUES ($1, 'Tie test')`, [CATEGORY]);
      // Three identical widgets, inserted out of id order, and one gadget.
      const rows = [
        [3, 'Tie Widget', 2],
        [1, 'Tie Widget', 2],
        [2, 'Tie Widget', 2],
        [4, 'Tie Gadget', 1],
      ] as const;
      for (const [n, name, price] of rows) {
        await db.query(
          `INSERT INTO products (id, sku, name, description, price, brand, category_id)
           VALUES ($1, $2, $3, 'An identical widget', $4, 'TieCo', $5)`,
          [id(n), `TIE-${n}`, name, price, CATEGORY],
        );
      }
    });

    afterAll(async () => {
      await db.query(`DELETE FROM products WHERE category_id = $1`, [CATEGORY]);
      await db.query(`DELETE FROM categories WHERE id = $1`, [CATEGORY]);
    });

    async function ids(qs: string): Promise<string[]> {
      const out: string[] = [];
      for (let page = 1; page <= 4; page++) {
        const res = await request(app()).get(`/products?category=${CATEGORY}&${qs}&pageSize=1&page=${page}`);
        out.push(...(res.body.items as { id: string }[]).map((p) => p.id));
      }
      return out;
    }

    // STP TC-SRCH-013 (FR-2.10): Verify each sort order is correct across page
    // boundaries (ties within any order, relevance included, go by product
    // id, so one-item pages neither repeat nor skip a tied product)
    it.each([
      ['sort=price_asc', [4, 1, 2, 3]],
      ['sort=price_desc', [1, 2, 3, 4]],
      ['sort=name_asc', [4, 1, 2, 3]],
      ['sort=name_desc', [1, 2, 3, 4]],
      ['query=widget&sort=relevance', [1, 2, 3, 4]],
    ])('breaks ties by product id for %s', async (qs, order) => {
      expect(await ids(qs)).toEqual(order.map(id));
    });
  });
});

describe('GET /products/featured against the sample catalog (PCAT-EXT-05)', () => {
  const FEATURED = ['Organic Bananas', 'Sourdough Bread', 'Strawberries', 'Whole Milk'];
  const itemNames = (body: { items: { name: string }[] }) => body.items.map((p) => p.name);

  // STP TC-SRCH-012 (FR-2.9): Verify featured products are returned
  // independently of any search or filter, with limit honored from 1 to 50
  // and rejected outside that range.
  it('returns the featured products, by name, up to limit', async () => {
    const res = await request(app()).get('/products/featured');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['items']);
    expect(itemNames(res.body)).toEqual(FEATURED);
    expect(res.body.items[0]).toEqual({
      id: BANANAS_ID,
      sku: 'PRD-0001',
      name: 'Organic Bananas',
      price: '0.69',
      brand: 'FreshFarms',
      primaryImageUrl: '/images/products/banana.jpeg',
      availability: 'IN_STOCK',
    });

    expect(itemNames((await request(app()).get('/products/featured?limit=1')).body)).toEqual(['Organic Bananas']);
    expect(itemNames((await request(app()).get('/products/featured?limit=50')).body)).toEqual(FEATURED);

    // Search and filter parameters have no effect.
    const filtered = await request(app()).get(`/products/featured?query=cheese&category=${DAIRY}&brand=Oatly`);
    expect(filtered.body).toEqual(res.body);

    for (const limit of [0, 51]) {
      const bad = await request(app()).get(`/products/featured?limit=${limit}`);
      expect(bad.status).toBe(400);
      expect(bad.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { parameter: 'limit' } });
    }
  });
});

describe('GET /products/{productId} against the sample catalog (PCAT-EXT-02)', () => {
  // STP TC-SRCH-008 (FR-2.5): Verify the product detail view returns name,
  // description, price, brand, its images (zero or more) in sort order, and
  // availability; an unknown or malformed id returns 404.
  it('returns the Table 5-2 detail', async () => {
    const res = await request(app()).get(`/products/${BANANAS_ID}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: BANANAS_ID,
      sku: 'PRD-0001',
      name: 'Organic Bananas',
      description: 'A bunch of ripe organic bananas, about 2 lbs.',
      price: '0.69',
      brand: 'FreshFarms',
      category: { id: FRUITS, name: 'Fruits' },
      images: [
        { id: expect.any(String), url: '/images/products/banana.jpeg', sortOrder: 0 },
      ],
      inventoryCount: 150,
      availability: 'IN_STOCK',
    });
  });

  it('returns an empty images array for an imageless product', async () => {
    const res = await request(app()).get(`/products/${CHEDDAR_ID}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ images: [], availability: 'IN_STOCK' });
  });

  it('returns OUT_OF_STOCK for an out-of-stock product', async () => {
    const res = await request(app()).get(`/products/${STRAWBERRIES_ID}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ inventoryCount: 0, availability: 'OUT_OF_STOCK' });
  });

  it('orders images by sortOrder, ties by image id', async () => {
    const product = '00000000-0000-4000-b000-0000000000d1';
    await db.query(
      `INSERT INTO products (id, sku, name, price, brand, category_id) VALUES ($1, 'IMG-ORDER', 'Image order', 1, 'x', $2)`,
      [product, FRUITS],
    );
    await db.query(
      `INSERT INTO product_images (id, product_id, url, sort_order) VALUES
         ('00000000-0000-4000-c000-0000000000d1', $1, '/c.jpg', 7),
         ('00000000-0000-4000-c000-0000000000d3', $1, '/b.jpg', 3),
         ('00000000-0000-4000-c000-0000000000d2', $1, '/a.jpg', 3)`,
      [product],
    );
    try {
      const res = await request(app()).get(`/products/${product}`);
      expect(res.body.images).toEqual([
        { id: '00000000-0000-4000-c000-0000000000d2', url: '/a.jpg', sortOrder: 3 },
        { id: '00000000-0000-4000-c000-0000000000d3', url: '/b.jpg', sortOrder: 3 },
        { id: '00000000-0000-4000-c000-0000000000d1', url: '/c.jpg', sortOrder: 7 },
      ]);
    } finally {
      await db.query(`DELETE FROM products WHERE id = $1`, [product]);
    }
  });

  it.each([
    ['an unknown id', '00000000-0000-4000-b000-0000000000ff'],
    ['a malformed id', 'bananas'],
  ])('returns 404 RESOURCE_NOT_FOUND for %s', async (_what, productId) => {
    const res = await request(app()).get(`/products/${productId}`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'RESOURCE_NOT_FOUND', message: expect.any(String), details: {} } });
  });
});

describe('GET /categories and /categories/{categoryId} against the sample catalog (PCAT-EXT-03, PCAT-EXT-04)', () => {
  // STP TC-SRCH-004 (FR-2.3): Verify GET /categories returns the root
  // categories, parentId returns direct children, GET /categories/{id}
  // returns subcategories, and an unknown id returns 404.
  it('lists the root categories without parentId', async () => {
    const res = await request(app()).get('/categories');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      categories: [
        { id: BAKERY, name: 'Bakery', parentCategoryId: null, hasSubcategories: false },
        { id: DAIRY, name: 'Dairy', parentCategoryId: null, hasSubcategories: true },
        { id: PRODUCE, name: 'Produce', parentCategoryId: null, hasSubcategories: true },
      ],
    });
  });

  it('lists the direct children of parentId', async () => {
    const res = await request(app()).get(`/categories?parentId=${PRODUCE}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      categories: [
        { id: FRUITS, name: 'Fruits', parentCategoryId: PRODUCE, hasSubcategories: false },
        { id: VEGETABLES, name: 'Vegetables', parentCategoryId: PRODUCE, hasSubcategories: false },
      ],
    });
    const leaf = await request(app()).get(`/categories?parentId=${BAKERY}`);
    expect(leaf.body).toEqual({ categories: [] });
  });

  it('returns a category with its subcategories', async () => {
    const dairy = await request(app()).get(`/categories/${DAIRY}`);
    expect(dairy.status).toBe(200);
    expect(dairy.body).toEqual({
      id: DAIRY,
      name: 'Dairy',
      parentCategoryId: null,
      subcategories: [
        { id: CHEESE, name: 'Cheese' },
        { id: MILK, name: 'Milk' },
      ],
    });

    const milk = await request(app()).get(`/categories/${MILK}`);
    expect(milk.body).toEqual({ id: MILK, name: 'Milk', parentCategoryId: DAIRY, subcategories: [] });
  });

  it('returns 404 for an unknown parentId or categoryId, and 400 for a malformed parentId', async () => {
    const unknown = '00000000-0000-4000-a000-0000000000ff';
    for (const path of [`/categories?parentId=${unknown}`, `/categories/${unknown}`, '/categories/dairy']) {
      const res = await request(app()).get(path);
      expect(res.status, path).toBe(404);
      expect(res.body.error.code).toBe('RESOURCE_NOT_FOUND');
    }
    const malformed = await request(app()).get('/categories?parentId=dairy');
    expect(malformed.status).toBe(400);
    expect(malformed.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { parameter: 'parentId' } });
  });
});

describe('index usage (PS ICD §4.2.1)', () => {
  /** The plan of the page query searchProducts runs for `qs`, with sequential scans disabled. */
  async function plan(qs: string): Promise<string> {
    const { page } = buildSearchQueries(parseProductSearch(Object.fromEntries(new URLSearchParams(qs))));
    await db.exec('SET enable_seqscan = off');
    try {
      const { rows } = await db.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${page.text}`, page.values);
      return rows.map((r) => r['QUERY PLAN']).join('\n');
    } finally {
      await db.exec('RESET enable_seqscan');
    }
  }

  // STP TC-SRCH-016 (FR-2.11): Verify search, filter, and sort queries use the
  // §4.2.1 indexes rather than full-table scans (partial: the sample catalog
  // is too small for the planner to prefer an index on its own, so
  // sequential scans are disabled to show each query can be answered from its
  // index; the indexes' existence is checked in schema.test.ts)
  it.each([
    ['query=milk', ['products_name_trgm_idx', 'products_description_trgm_idx']],
    [`category=${DAIRY}`, ['products_category_price_brand_idx']],
    ['brand=oatly', ['products_brand_idx']],
    ['sort=price_asc', ['products_price_idx']],
    ['sort=price_desc', ['products_price_idx']],
    ['', ['products_name_idx', 'product_images_product_idx']],
    ['sort=name_desc', ['products_name_idx']],
  ])('the page query for "%s" uses %j', async (qs, indexNames) => {
    const text = await plan(qs);
    for (const name of indexNames) expect(text).toContain(name);
    expect(text).not.toMatch(/Seq Scan on products/);
  });

  // STP TC-SRCH-016 (FR-2.11): (partial, as above) category, price range, and
  // brand combined are answered from one of the §4.2.1 product indexes; which
  // one the planner picks depends on statistics.
  it('answers combined filters from a product index', async () => {
    const text = await plan(`category=${DAIRY}&priceMin=1&priceMax=4.50&brand=Oatly`);
    expect(text).toMatch(/products_(category_price_brand|price|brand)_idx/);
    expect(text).not.toMatch(/Seq Scan on products/);
  });
});
