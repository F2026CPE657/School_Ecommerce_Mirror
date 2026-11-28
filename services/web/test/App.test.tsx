// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubSearchProducts } from '../src/api.ts';
import type { PaginatedProducts, ProductSearch } from '../src/api.ts';
import { App, PAGE_SIZE, PLACEHOLDER_IMAGE, pageNumbers } from '../src/App.tsx';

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

  it('shows the image, falling back to the shared placeholder, then the initial, if it fails to load', async () => {
    render(<App search={stubSearchProducts} />);
    await screen.findByText('All 11 products');

    search('sourdough');
    const img = await screen.findByRole('img', { name: 'Sourdough Bread' });
    expect(img.getAttribute('src')).toBe('/images/products/sourdoughbread.jpeg');

    fireEvent.error(img);

    // The placeholder is decorative (alt=""), so it isn't an "img" by role.
    const card = screen.getByRole('listitem');
    const placeholder = card.querySelector('img.placeholder')!;
    expect(placeholder.getAttribute('src')).toBe(PLACEHOLDER_IMAGE);
    expect(placeholder.getAttribute('alt')).toBe('');
    expect(card.textContent).toContain('In stock');

    fireEvent.error(placeholder);

    expect(card.querySelector('img')).toBeNull();
    expect(card.querySelector('.initial')?.textContent).toBe('S');
  });

  it('shows the shared placeholder for a product without an image', async () => {
    render(<App search={stubSearchProducts} />);
    await screen.findByText('All 11 products');

    search('cheddar');
    await screen.findByText('1 product for “cheddar”');

    expect(screen.getByRole('listitem').querySelector('img.placeholder')?.getAttribute('src')).toBe(
      '/images/products/placeholder.svg',
    );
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

  it('jumps straight to a numbered page and says which products are showing', async () => {
    const searchFn = vi.fn(async ({ page: n = 1 }: ProductSearch) => page([], n, 3));
    render(<App search={searchFn} />);
    expect(await screen.findByText('Showing 1–12 of 30')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Page 1' }).getAttribute('aria-current')).toBe('page');

    fireEvent.click(screen.getByRole('button', { name: 'Page 3' }));

    expect(await screen.findByText('Showing 25–30 of 30')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Page 3' }).getAttribute('aria-current')).toBe('page');
    expect(searchFn).toHaveBeenLastCalledWith(expect.objectContaining({ page: 3, pageSize: PAGE_SIZE }));
  });

  it('shows more per page when asked, starting again from page 1', async () => {
    const searchFn = vi.fn(async ({ page: n = 1, pageSize = PAGE_SIZE }: ProductSearch) => ({
      items: [],
      page: n,
      pageSize,
      totalItems: 30,
      totalPages: Math.ceil(30 / pageSize),
    }));
    render(<App search={searchFn} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Page 2' }));
    await screen.findByText('Showing 13–24 of 30');

    fireEvent.change(screen.getByRole('combobox', { name: /per page/ }), { target: { value: '24' } });

    expect(await screen.findByText('Showing 1–24 of 30')).toBeTruthy();
    expect(searchFn).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, pageSize: 24 }));
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
  });
});

describe('pageNumbers', () => {
  it('lists every page when there are few', () => {
    expect(pageNumbers(1, 1)).toEqual([1]);
    expect(pageNumbers(2, 4)).toEqual([1, 2, 3, 4]);
    expect(pageNumbers(4, 5)).toEqual([1, 2, 3, 4, 5]);
  });

  it('puts gaps around the current page in a long list', () => {
    expect(pageNumbers(1, 10)).toEqual([1, 2, 'gap', 10]);
    expect(pageNumbers(5, 10)).toEqual([1, 'gap', 4, 5, 6, 'gap', 10]);
    expect(pageNumbers(10, 10)).toEqual([1, 'gap', 9, 10]);
  });

  it('never hides a single page behind a gap', () => {
    expect(pageNumbers(4, 10)).toEqual([1, 2, 3, 4, 5, 'gap', 10]);
    expect(pageNumbers(7, 10)).toEqual([1, 'gap', 6, 7, 8, 9, 10]);
  });
});

it('ignores a response that arrives after a newer search started', async () => {
  // Results page searches only (the brand list also calls search, with pageSize 100).
  const pending: { params: ProductSearch; resolve: (result: PaginatedProducts) => void }[] = [];
  const searchFn = (params: ProductSearch) =>
    new Promise<PaginatedProducts>((resolve) => {
      if (params.pageSize === PAGE_SIZE) pending.push({ params, resolve });
    });
  render(<App search={searchFn} />);

  search('milk');
  const opening = pending.find((p) => p.params.query === undefined)!;
  const milk = pending.find((p) => p.params.query === 'milk')!;
  // Resolve the newer search first, then the stale opening one.
  await act(async () => milk.resolve(page([], 1, 1, 2)));
  await act(async () => opening.resolve(page([], 1, 1, 11)));

  expect(screen.getByText('2 products for “milk”')).toBeTruthy();
});

function page(items: PaginatedProducts['items'], n: number, totalPages: number, totalItems = 30): PaginatedProducts {
  return { items, page: n, pageSize: PAGE_SIZE, totalItems, totalPages };
}
