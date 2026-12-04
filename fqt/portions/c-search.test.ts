import { describe, expect, it } from 'vitest';

import { CATEGORIES, SAMPLE, createProduct, lit } from '../lib/catalog.ts';
import { customer, runTag } from '../lib/customers.ts';
import { api, expectError, expectStatus } from '../lib/http.ts';
import { psql } from '../lib/kube.ts';
import { update } from '../lib/state.ts';

// Portion C: Customers Search for Items (FQT plan Appendix A). Guests and
// customers search, browse categories, filter, sort, page, and view product
// details (PCAT-EXT-01 to 05). For GUI steps the driver checks the server half
// (the GUI's request and its response); the tester checks the screen. The
// sample catalog is small, so paging steps use small page sizes.

interface Summary {
  id: string;
  name: string;
  price: string;
  brand: string;
}

interface Page {
  items: Summary[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

const DAIRY_PRODUCTS = 4; // Whole Milk, Oat Milk, Sharp Cheddar Cheese, Fresh Mozzarella

function query(params: Record<string, string | number>): string {
  return new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
}

async function search(params: Record<string, string | number>): Promise<Page> {
  const res = await api<Page>('GET', `/products?${query(params)}`);
  expectStatus(res, 200);
  return res.body;
}

/** Every page of a search, concatenated in order. */
async function allPages(params: Record<string, string | number>): Promise<Summary[]> {
  const first = await search({ ...params, page: 1 });
  const items = [...first.items];
  for (let page = 2; page <= first.totalPages; page++) items.push(...(await search({ ...params, page })).items);
  return items;
}

const names = (items: Summary[]) => items.map((i) => i.name);
const prices = (items: Summary[]) => items.map((i) => Number(i.price));

/** The plan's EXPLAIN lines for a query run as the service runs it. */
function explain(sql: string): string {
  return psql(`SET search_path = search, public;\nSET enable_seqscan = off;\nEXPLAIN ${sql}`, { readOnly: true })
    .map((row) => row.join(' '))
    .join('\n');
}

describe('Portion C: Customers Search for Items', () => {
  // ------------------------------------------------------------ text search
  it('C-1  guest searches a word in product names ("Milk") → those products listed', async () => {
    const body = await search({ query: 'Milk' });
    expect(names(body.items)).toEqual(expect.arrayContaining(['Whole Milk', 'Oat Milk']));
  });

  it('C-2  guest searches a word only in descriptions ("clamshell") → that product listed', async () => {
    const body = await search({ query: 'clamshell' });
    expect(body.items.map((i) => i.id)).toContain(SAMPLE.strawberries);
  });

  it("C-3  C-01, logged in, repeats C-1 and C-2 → identical results to the guest's", async () => {
    const c1 = await customer('C-01');
    for (const q of ['Milk', 'clamshell']) {
      const guest = await api('GET', `/products?${query({ query: q })}`);
      const loggedIn = await api('GET', `/products?${query({ query: q })}`, { as: c1 });
      expectStatus(loggedIn, 200);
      expect(loggedIn.body).toEqual(guest.body);
    }
  });

  it('C-4  search a misspelled name ("Strawbery") → the intended product appears', async () => {
    expect((await search({ query: 'Strawbery' })).items.map((i) => i.id)).toContain(SAMPLE.strawberries);
  });

  it('C-5  search a partial term ("Chedd") → relevant products appear', async () => {
    expect((await search({ query: 'Chedd' })).items.map((i) => i.id)).toContain(SAMPLE.cheddar);
  });

  // ------------------------------------------------------------ categories
  it('C-6  open the category menu → the root categories', async () => {
    const res = await api('GET', '/categories');
    expectStatus(res, 200);
    const roots = res.body.categories as { id: string; parentCategoryId: string | null }[];
    expect(roots.map((c) => c.id)).toEqual(expect.arrayContaining([CATEGORIES.produce, CATEGORIES.dairy]));
    expect(roots.every((c) => c.parentCategoryId === null)).toBe(true);
  });

  it('C-7  expand Produce in the menu → its direct children', async () => {
    const res = await api('GET', `/categories?parentId=${CATEGORIES.produce}`);
    expectStatus(res, 200);
    const children = res.body.categories as { id: string; parentCategoryId: string }[];
    expect(children.map((c) => c.id)).toEqual(expect.arrayContaining([CATEGORIES.fruits, CATEGORIES.vegetables]));
    expect(children.every((c) => c.parentCategoryId === CATEGORIES.produce)).toBe(true);
  });

  it('C-8  open the Produce category page → its subcategories', async () => {
    const res = await api('GET', `/categories/${CATEGORIES.produce}`);
    expectStatus(res, 200);
    expect(res.body.subcategories.map((c: { id: string }) => c.id)).toEqual(
      expect.arrayContaining([CATEGORIES.fruits, CATEGORIES.vegetables]),
    );
  });

  it('C-9  request an unknown category ID → 404', async () => {
    expectError(await api('GET', '/categories/00000000-0000-4000-a000-0000000000ff'), 404, 'RESOURCE_NOT_FOUND');
  });

  // ------------------------------------------------------------ filters and detail
  it('C-10 filter by top-level Produce → products from Fruits and Vegetables included', async () => {
    const ids = (await allPages({ category: CATEGORIES.produce, pageSize: 100 })).map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining([SAMPLE.bananas, SAMPLE.apples, SAMPLE.carrots]));
    expect(ids).not.toContain(SAMPLE.milk);
  });

  it('C-11 filter by category, price range, and brand together → only products meeting all three', async () => {
    const items = await allPages({ category: CATEGORIES.produce, priceMin: '1.00', priceMax: '2.00', brand: 'GreenValley', pageSize: 100 });
    expect(items.map((i) => i.id)).toEqual(expect.arrayContaining([SAMPLE.carrots]));
    for (const item of items) {
      expect(item.brand.toLowerCase()).toBe('greenvalley');
      expect(Number(item.price)).toBeGreaterThanOrEqual(1);
      expect(Number(item.price)).toBeLessThanOrEqual(2);
    }
  });

  it('C-12 minimum price above the maximum → 400 VALIDATION_ERROR', async () => {
    expectError(await api('GET', `/products?${query({ priceMin: '5.00', priceMax: '1.00' })}`), 400, 'VALIDATION_ERROR');
  });

  it('C-13 filter with a malformed category ID → 400 VALIDATION_ERROR', async () => {
    expectError(await api('GET', '/products?category=not-a-uuid'), 400, 'VALIDATION_ERROR');
  });

  it('C-14 open a product → name, description, price, brand, images in sort order, availability', async () => {
    const res = await api('GET', `/products/${SAMPLE.bananas}`);
    expectStatus(res, 200);
    expect(res.body).toMatchObject({
      id: SAMPLE.bananas,
      name: 'Organic Bananas',
      description: expect.any(String),
      price: expect.stringMatching(/^\d+\.\d{2}$/),
      brand: 'FreshFarms',
      availability: expect.stringMatching(/^(IN_STOCK|OUT_OF_STOCK)$/),
    });
    const orders = (res.body.images as { sortOrder: number }[]).map((i) => i.sortOrder);
    expect(orders.length).toBeGreaterThan(0);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
  });

  it('C-15 open a product page for an unknown product ID → 404', async () => {
    expectError(await api('GET', '/products/00000000-0000-4000-b000-0000000000ff'), 404, 'RESOURCE_NOT_FOUND');
  });

  // ------------------------------------------------------------ paging and featured
  it('C-16 broad search → current page, page count, and total items', async () => {
    const body = await search({ pageSize: 3 });
    expect(body).toMatchObject({ page: 1, pageSize: 3 });
    expect(body.totalItems).toBeGreaterThan(3);
    expect(body.totalPages).toBe(Math.ceil(body.totalItems / 3));
  });

  it('C-17 step through every results page → no product repeated or missing', async () => {
    const first = await search({ pageSize: 3 });
    const items = await allPages({ pageSize: 3 });
    const ids = items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(first.totalItems);
  });

  it('C-18 request one page past totalPages → an empty list', async () => {
    const first = await search({ pageSize: 3 });
    const past = await search({ pageSize: 3, page: first.totalPages + 1 });
    expect(past.items).toEqual([]);
  });

  it('C-19 pageSize 1, then 100 → each honored', async () => {
    const one = await search({ pageSize: 1 });
    expect(one.pageSize).toBe(1);
    expect(one.items).toHaveLength(1);
    const hundred = await search({ pageSize: 100 });
    expect(hundred.pageSize).toBe(100);
    expect(hundred.items).toHaveLength(Math.min(100, hundred.totalItems));
  });

  it('C-20 pageSize 0, then 101 → 400 VALIDATION_ERROR for each', async () => {
    for (const pageSize of [0, 101]) expectError(await api('GET', `/products?pageSize=${pageSize}`), 400, 'VALIDATION_ERROR');
  });

  it('C-21 home page, search, home again → the same featured products', async () => {
    const before = await api('GET', '/products/featured');
    expectStatus(before, 200);
    expect(before.body.items.length).toBeGreaterThan(0);
    await search({ query: 'Milk', category: CATEGORIES.dairy });
    const after = await api('GET', '/products/featured');
    expect(after.body).toEqual(before.body);
  });

  it('C-22 featured products with limit 1, then 50 → each honored', async () => {
    const one = await api('GET', '/products/featured?limit=1');
    expectStatus(one, 200);
    expect(one.body.items).toHaveLength(1);
    const fifty = await api('GET', '/products/featured?limit=50');
    expectStatus(fifty, 200);
    expect(fifty.body.items.length).toBeLessThanOrEqual(50);
  });

  it('C-23 featured products with limit 0, then 51 → 400 for each', async () => {
    for (const limit of [0, 51]) expectError(await api('GET', `/products/featured?limit=${limit}`), 400, 'VALIDATION_ERROR');
  });

  // ------------------------------------------------------------ sorting
  it('C-24 sort by price, low to high → correct order across page boundaries', async () => {
    const p = prices(await allPages({ sort: 'price_asc', pageSize: 3 }));
    expect(p).toEqual([...p].sort((a, b) => a - b));
  });

  it('C-25 sort by price, high to low → correct order across pages', async () => {
    const p = prices(await allPages({ sort: 'price_desc', pageSize: 3 }));
    expect(p).toEqual([...p].sort((a, b) => b - a));
  });

  // Name sorts use the Dairy category, whose names compare the same in any
  // collation, so the check doesn't depend on the database's locale.
  it('C-26 sort Dairy by name, A to Z → correct order across pages', async () => {
    const n = names(await allPages({ category: CATEGORIES.dairy, sort: 'name_asc', pageSize: 2 }));
    expect(n).toHaveLength(DAIRY_PRODUCTS);
    expect(n).toEqual([...n].sort());
  });

  it('C-27 sort Dairy by name, Z to A → correct order across pages', async () => {
    const n = names(await allPages({ category: CATEGORIES.dairy, sort: 'name_desc', pageSize: 2 }));
    expect(n).toHaveLength(DAIRY_PRODUCTS);
    expect(n).toEqual([...n].sort().reverse());
  });

  it('C-28 search without a sort → relevance order; browse without a search → name A to Z', async () => {
    const plain = await search({ query: 'Milk' });
    const relevance = await search({ query: 'Milk', sort: 'relevance' });
    expect(plain.items).toEqual(relevance.items);
    const browse = await search({ category: CATEGORIES.dairy });
    const byName = await search({ category: CATEGORIES.dairy, sort: 'name_asc' });
    expect(browse.items).toEqual(byName.items);
  });

  it('C-29 relevance sort without a query, then an unknown sort → 400 for each', async () => {
    expectError(await api('GET', '/products?sort=relevance'), 400, 'VALIDATION_ERROR');
    expectError(await api('GET', '/products?sort=cheapest'), 400, 'VALIDATION_ERROR');
  });

  // ------------------------------------------------------------ index freshness and plans
  it('C-30 add a product through the data-management path → found by search at once', async () => {
    const name = `Kumquat ${runTag()}`;
    const id = createProduct({ name, price: '3.25', inventory: 10, brand: 'FqtFresh', categoryId: CATEGORIES.vegetables });
    update((s) => {
      s.products['C-30 new product'] = id;
    });
    expect((await search({ query: 'Kumquat' })).items.map((i) => i.id)).toContain(id);
  });

  it("C-31 change another product's name, description, price, and brand → search, filter, sort reflect it", async () => {
    const id = createProduct({ name: `Parsnip ${runTag()}`, price: '1.10', inventory: 10, brand: 'OldBrand', categoryId: CATEGORIES.vegetables });
    const brand = `NewBrand${runTag()}`;
    psql(
      `UPDATE search.products SET name = ${lit(`Rutabaga ${runTag()}`)}, description = 'Waxed golden turnip',
         price = 7.77, brand = ${lit(brand)}, updated_at = now() WHERE id = ${lit(id)};`,
    );
    expect((await search({ query: 'Rutabaga' })).items.map((i) => i.id)).toContain(id);
    expect((await search({ query: 'turnip' })).items.map((i) => i.id)).toContain(id);
    const byBrand = await search({ brand, priceMin: '7.77', priceMax: '7.77' });
    expect(byBrand.items.map((i) => i.id)).toEqual([id]);
    const sorted = await allPages({ category: CATEGORIES.vegetables, sort: 'price_desc', pageSize: 100 });
    expect(sorted.find((i) => i.id === id)?.price).toBe('7.77');
    expect(prices(sorted)).toEqual([...prices(sorted)].sort((a, b) => b - a));
  });

  // The sample catalog is small enough that PostgreSQL would scan it whole
  // whatever indexes exist, so the plans are read with sequential scans
  // disabled: an index plan then shows the index exists and fits the query.
  it('C-32 query plans for a text search, a combined filter, and a price sort → indexes, no full-table scan', () => {
    const plans = {
      'text search': explain(
        `SELECT p.id FROM products p WHERE ('milk' <% p.name OR 'milk' <% p.description)
           ORDER BY greatest(word_similarity('milk', p.name), word_similarity('milk', p.description)) DESC, p.id LIMIT 20;`,
      ),
      'combined filter': explain(
        `SELECT p.id FROM products p
          WHERE p.category_id = ANY(ARRAY(
                  WITH RECURSIVE tree AS (
                    SELECT id FROM categories WHERE id = ${lit(CATEGORIES.produce)}
                    UNION ALL SELECT c.id FROM categories c JOIN tree ON c.parent_category_id = tree.id)
                  SELECT id FROM tree))
            AND p.price >= 1.00 AND p.price <= 2.00 AND lower(p.brand) = lower('GreenValley')
          ORDER BY p.name, p.id LIMIT 20;`,
      ),
      'price sort': explain(`SELECT p.id FROM products p ORDER BY p.price, p.id LIMIT 20;`),
    };
    for (const [what, plan] of Object.entries(plans)) {
      expect(plan, what).toMatch(/Index|Bitmap/);
      expect(plan, what).not.toMatch(/Seq Scan on products/);
    }
  });
});
