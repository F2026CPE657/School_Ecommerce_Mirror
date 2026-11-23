import { describe, expect, it, vi } from 'vitest';

import {
  ApiRequestError,
  getProduct,
  listCategories,
  loadCategoryTree,
  STUB_CATEGORIES,
  STUB_PRODUCTS,
  searchProducts,
  stubGetProduct,
  stubListCategories,
  stubSearchProducts,
} from '../src/api.ts';

const EMPTY_PAGE = { items: [], page: 1, pageSize: 20, totalItems: 0, totalPages: 0 };

function fetchReturning(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

describe('searchProducts', () => {
  it('calls GET /api/products with the search as query parameters', async () => {
    const fetchFn = fetchReturning(200, EMPTY_PAGE);

    await searchProducts({ query: 'milk', page: 2, pageSize: 12 }, fetchFn);

    expect(fetchFn).toHaveBeenCalledWith('/api/products?query=milk&page=2&pageSize=12');
  });

  it('leaves out parameters that are not given', async () => {
    const fetchFn = fetchReturning(200, EMPTY_PAGE);

    await searchProducts({ query: '' }, fetchFn);

    expect(fetchFn).toHaveBeenCalledWith('/api/products?');
  });

  it('returns the response body', async () => {
    const result = await searchProducts({}, fetchReturning(200, EMPTY_PAGE));

    expect(result).toEqual(EMPTY_PAGE);
  });

  it('throws the API error code and message on a non-2xx answer', async () => {
    const fetchFn = fetchReturning(400, { error: { code: 'VALIDATION_ERROR', message: 'page must be at least 1' } });

    const err = await searchProducts({ page: 0 }, fetchFn).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({ status: 400, code: 'VALIDATION_ERROR', message: 'page must be at least 1' });
  });

  it('throws a generic error when the error body is not JSON', async () => {
    const fetchFn = vi.fn(async () => new Response('Bad Gateway', { status: 502 }));

    const err = await searchProducts({}, fetchFn).catch((e: unknown) => e);

    expect(err).toMatchObject({ status: 502, code: undefined, message: 'Search failed (HTTP 502)' });
  });
});

describe('stubSearchProducts', () => {
  it('returns the whole sample catalog sorted by name', async () => {
    const result = await stubSearchProducts({});

    expect(result.totalItems).toBe(STUB_PRODUCTS.length);
    expect(result.items[0]?.name).toBe('Baby Carrots');
    expect(result.items.at(-1)?.name).toBe('Whole Milk');
  });

  it('matches names and descriptions, ignoring case', async () => {
    const byName = await stubSearchProducts({ query: 'BANANA' });
    const byDescription = await stubSearchProducts({ query: 'gallon' });

    expect(byName.items.map((p) => p.name)).toEqual(['Banana Nut Muffins', 'Organic Bananas']);
    expect(byDescription.items.map((p) => p.name)).toEqual(['Oat Milk', 'Whole Milk']);
  });

  it('paginates', async () => {
    const result = await stubSearchProducts({ page: 2, pageSize: 2 });

    expect(result).toMatchObject({ page: 2, pageSize: 2, totalItems: 11, totalPages: 6 });
    expect(result.items.map((p) => p.name)).toEqual(['Broccoli Crowns', 'Fresh Mozzarella']);
  });

  it('returns ProductSummary fields only, with availability from stock', async () => {
    const { items } = await stubSearchProducts({ query: 'strawberries' });

    expect(items).toEqual([
      {
        id: '00000000-0000-4000-b000-000000000003',
        sku: 'PRD-0003',
        name: 'Strawberries',
        price: '3.99',
        brand: 'BerryGood',
        primaryImageUrl: '/images/products/strawberry.jpeg',
        availability: 'OUT_OF_STOCK',
      },
    ]);
  });
});

describe('search filters', () => {
  it('sends every filter as a query parameter', async () => {
    const fetchFn = vi.fn(async (_url: Parameters<typeof fetch>[0]) =>
      Response.json({ items: [], page: 1, pageSize: 12, totalItems: 0, totalPages: 0 }),
    );
    await searchProducts(
      { query: 'milk', category: 'c1', priceMin: '1.5', priceMax: '5', brand: 'Oatly', sort: 'price_asc', page: 2, pageSize: 12 },
      fetchFn,
    );
    const url = new URL(String(fetchFn.mock.calls[0]![0]), 'http://x');
    expect(url.pathname).toBe('/api/products');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      query: 'milk',
      category: 'c1',
      priceMin: '1.5',
      priceMax: '5',
      brand: 'Oatly',
      sort: 'price_asc',
      page: '2',
      pageSize: '12',
    });
  });

  it('leaves out filters that are not set', async () => {
    const fetchFn = vi.fn(async (_url: Parameters<typeof fetch>[0]) =>
      Response.json({ items: [], page: 1, pageSize: 12, totalItems: 0, totalPages: 0 }),
    );
    await searchProducts({ page: 1 }, fetchFn);
    expect(String(fetchFn.mock.calls[0]![0])).toBe('/api/products?page=1');
  });

  it('the stub filters like the service: category with subcategories, prices, brand, sort', async () => {
    const dairy = await stubSearchProducts({ category: STUB_CATEGORIES.find((c) => c.name === 'Dairy')!.id });
    expect(dairy.totalItems).toBe(4);
    const cheap = await stubSearchProducts({ priceMax: '1.99', sort: 'price_desc' });
    expect(cheap.items.map((p) => p.price)).toEqual(['1.99', '1.29', '0.69']);
    const brand = await stubSearchProducts({ brand: 'freshfarms' });
    expect(brand.totalItems).toBe(2);
    await expect(stubSearchProducts({ priceMin: '5', priceMax: '2' })).rejects.toThrow('priceMin must not exceed priceMax');
  });
});

describe('categories', () => {
  it('lists top-level categories, or a category’s children', async () => {
    const fetchFn = vi.fn(async (_url: Parameters<typeof fetch>[0]) => Response.json({ categories: [] }));
    await listCategories(undefined, fetchFn);
    await listCategories('p 1', fetchFn);
    expect(fetchFn.mock.calls.map(([u]) => String(u))).toEqual(['/api/categories', '/api/categories?parentId=p%201']);
  });

  it('builds the whole tree a level at a time', async () => {
    const tree = await loadCategoryTree(stubListCategories);
    expect(tree.map((c) => [c.name, c.children.map((k) => k.name)])).toEqual([
      ['Bakery', []],
      ['Dairy', ['Cheese', 'Milk']],
      ['Produce', ['Fruits', 'Vegetables']],
    ]);
  });
});

describe('product details', () => {
  it('fetches one product by id', async () => {
    const fetchFn = vi.fn(async (_url: Parameters<typeof fetch>[0]) => Response.json({ id: 'x' }));
    await getProduct('a b', fetchFn);
    expect(String(fetchFn.mock.calls[0]![0])).toBe('/api/products/a%20b');
  });

  it('says a missing product is no longer available', async () => {
    const fetchFn = vi.fn(async () =>
      Response.json({ error: { code: 'PRODUCT_NOT_FOUND', message: 'x', details: {} } }, { status: 404 }),
    );
    await expect(getProduct('x', fetchFn)).rejects.toThrow('This product is no longer available.');
  });

  it('the stub returns the sample product in full', async () => {
    const cheddar = await stubGetProduct('00000000-0000-4000-b000-000000000008');
    expect(cheddar).toMatchObject({
      name: 'Sharp Cheddar Cheese',
      description: 'Aged sharp cheddar, 8 oz block.',
      category: { name: 'Cheese' },
      images: [],
      inventoryCount: 40,
      availability: 'IN_STOCK',
    });
    expect((await stubGetProduct('00000000-0000-4000-b000-000000000001')).images).toHaveLength(1);
  });
});
