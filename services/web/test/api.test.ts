import { describe, expect, it, vi } from 'vitest';

import { ApiRequestError, STUB_PRODUCTS, searchProducts, stubSearchProducts } from '../src/api.ts';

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
        primaryImageUrl: null,
        availability: 'OUT_OF_STOCK',
      },
    ]);
  });
});
