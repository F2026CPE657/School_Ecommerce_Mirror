// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubSearchProducts } from '../src/api.ts';
import type { PaginatedProducts, ProductSearch } from '../src/api.ts';
import { App, PAGE_SIZE } from '../src/App.tsx';

afterEach(cleanup);

function searchBox() {
  return screen.getByRole('searchbox', { name: 'Search products' });
}

function search(text: string) {
  fireEvent.change(searchBox(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
}

function productNames() {
  return screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
}

describe('search page', () => {
  it('opens on the whole catalog', async () => {
    const searchFn = vi.fn(stubSearchProducts);
    render(<App search={searchFn} />);

    expect(await screen.findByText('All 11 products')).toBeTruthy();
    expect(searchFn).toHaveBeenCalledWith({ query: undefined, page: 1, pageSize: PAGE_SIZE });
    expect(productNames()).toHaveLength(11);
  });

  it('shows loading until results arrive', async () => {
    render(<App search={stubSearchProducts} />);

    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(await screen.findByText('All 11 products')).toBeTruthy();
  });

  it('searches for the trimmed text on submit', async () => {
    const searchFn = vi.fn(stubSearchProducts);
    render(<App search={searchFn} />);
    await screen.findByText('All 11 products');

    search('  banana ');

    expect(await screen.findByText('2 products for “banana”')).toBeTruthy();
    expect(searchFn).toHaveBeenLastCalledWith({ query: 'banana', page: 1, pageSize: PAGE_SIZE });
    expect(productNames()).toEqual(['Banana Nut Muffins', 'Organic Bananas']);
  });

  it('says so when one product matches', async () => {
    render(<App search={stubSearchProducts} />);
    await screen.findByText('All 11 products');

    search('cheddar');

    expect(await screen.findByText('1 product for “cheddar”')).toBeTruthy();
  });

  it('says so when nothing matches', async () => {
    render(<App search={stubSearchProducts} />);
    await screen.findByText('All 11 products');

    search('xyzzy');

    expect(await screen.findByText('No products match “xyzzy”.')).toBeTruthy();
  });

  it('says so when the catalog is empty', async () => {
    render(<App search={() => Promise.resolve(page([], 1, 0, 0))} />);

    expect(await screen.findByText('No products yet.')).toBeTruthy();
  });

  it('shows the error when the search fails', async () => {
    render(<App search={() => Promise.reject(new Error('HTTP 502'))} />);

    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't load products: HTTP 502");
  });

  it('shows a non-Error rejection as text', async () => {
    render(<App search={() => Promise.reject('offline')} />);

    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't load products: offline");
  });
});

describe('product cards', () => {
  it('shows brand, name, price, and stock', async () => {
    render(<App search={stubSearchProducts} />);
    await screen.findByText('All 11 products');

    search('strawberries');
    await screen.findByText('1 product for “strawberries”');

    const card = screen.getByRole('listitem');
    expect(card.textContent).toContain('BerryGood');
    expect(card.textContent).toContain('Strawberries');
    expect(card.textContent).toContain('$3.99');
    expect(card.textContent).toContain('Out of stock');
  });

  it('shows the image, falling back to the initial if it fails to load', async () => {
    render(<App search={stubSearchProducts} />);
    await screen.findByText('All 11 products');

    search('sourdough');
    const img = await screen.findByRole('img', { name: 'Sourdough Bread' });
    expect(img.getAttribute('src')).toBe('/images/products/prd-0010-1.jpg');

    fireEvent.error(img);

    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByRole('listitem').textContent).toContain('In stock');
    expect(screen.getByRole('listitem').querySelector('.placeholder')?.textContent).toBe('S');
  });
});

describe('pagination', () => {
  it('is hidden when everything fits on one page', async () => {
    render(<App search={stubSearchProducts} />);
    await screen.findByText('All 11 products');

    expect(screen.queryByRole('navigation', { name: 'Pages' })).toBeNull();
  });

  it('moves between pages, and a new search goes back to page 1', async () => {
    const searchFn = vi.fn(async ({ page: n = 1 }: ProductSearch) => page([], n, 3));
    render(<App search={searchFn} />);
    expect(await screen.findByText('Page 1 of 3')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Previous' }).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Page 2 of 3')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Page 3 of 3')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next' }).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('Page 2 of 3')).toBeTruthy();

    search('milk');
    expect(await screen.findByText('Page 1 of 3')).toBeTruthy();
    expect(searchFn).toHaveBeenLastCalledWith({ query: 'milk', page: 1, pageSize: PAGE_SIZE });
  });
});

it('ignores a response that arrives after a newer search started', async () => {
  const pending: ((result: PaginatedProducts) => void)[] = [];
  const searchFn = (_: ProductSearch) => new Promise<PaginatedProducts>((resolve) => pending.push(resolve));
  render(<App search={searchFn} />);

  search('milk');
  // Resolve the newer search first, then the stale opening one.
  await act(async () => pending[1]?.(page([], 1, 1, 2)));
  await act(async () => pending[0]?.(page([], 1, 1, 11)));

  expect(screen.getByText('2 products for “milk”')).toBeTruthy();
});

function page(items: PaginatedProducts['items'], n: number, totalPages: number, totalItems = 30): PaginatedProducts {
  return { items, page: n, pageSize: PAGE_SIZE, totalItems, totalPages };
}
