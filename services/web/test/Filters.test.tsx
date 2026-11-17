// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadCategoryTree, stubListCategories, stubSearchProducts } from '../src/api.ts';
import { App, PAGE_SIZE } from '../src/App.tsx';
import { matchBrand, matchCategory } from '../src/Filters.tsx';

afterEach(cleanup);

function names() {
  return screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
}

/** The results the page is showing, once they've loaded. */
async function shows(summary: string) {
  expect(await screen.findByText(summary)).toBeTruthy();
}

function renderShop() {
  const searchFn = vi.fn(stubSearchProducts);
  render(<App search={searchFn} categories={stubListCategories} />);
  return searchFn;
}

function searchFor(text: string) {
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
}

/**
 * Searches for "o", which matches every product in the sample catalog, so
 * the filter tests start from all 11 with the filters showing.
 */
async function searchEverything() {
  await shows('All 11 products');
  searchFor('o');
  await shows('11 products for “o”');
  // The category tree loads separately.
  await screen.findByRole('radio', { name: 'Dairy' });
}

/** The last search the results page made (not the brand-list scan). */
function lastSearch(searchFn: ReturnType<typeof renderShop>) {
  return searchFn.mock.calls
    .map(([p]) => p)
    .filter((p) => p.pageSize === PAGE_SIZE)
    .at(-1);
}

describe('when the filters show', () => {
  it('shows only the sort order before a search', async () => {
    renderShop();
    await shows('All 11 products');

    expect(screen.queryByRole('complementary', { name: 'Filters' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Under $2' })).toBeNull();
    expect(screen.getByLabelText('Sort by')).toBeTruthy();
  });

  it('shows the filters after a search, and hides and resets them when the search is cleared', async () => {
    renderShop();
    await searchEverything();
    expect(screen.getByRole('complementary', { name: 'Filters' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Under $2' }));
    await shows('3 products for “o”');
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'price_desc' } });

    searchFor('');
    await shows('All 11 products');
    expect(screen.queryByRole('complementary', { name: 'Filters' })).toBeNull();
    // The sort order is kept.
    expect((screen.getByLabelText('Sort by') as HTMLSelectElement).value).toBe('price_desc');
    await waitFor(() => expect(names()[0]).toBe('Banana Nut Muffins'));
  });

  it('sorts while browsing, without a search', async () => {
    renderShop();
    await shows('All 11 products');

    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'price_asc' } });
    await waitFor(() => expect(names()[0]).toBe('Organic Bananas'));
  });
});

describe('searching for a category name', () => {
  it('"cheese" shows every cheese, Fresh Mozzarella included', async () => {
    const searchFn = renderShop();
    await searchEverything();

    searchFor('cheese');

    await shows('2 products in Cheese');
    expect(names()).toEqual(['Fresh Mozzarella', 'Sharp Cheddar Cheese']);
    expect(lastSearch(searchFn)).toMatchObject({ query: undefined, category: '00000000-0000-4000-a000-000000000006' });
    expect((screen.getByRole('radio', { name: 'Cheese' }) as HTMLInputElement).checked).toBe(true);
  });

  it('"dairy" shows the whole Dairy category, subcategories included', async () => {
    renderShop();
    await searchEverything();

    searchFor('Dairy');

    await shows('4 products in Dairy');
    expect(names()).toEqual(['Fresh Mozzarella', 'Oat Milk', 'Sharp Cheddar Cheese', 'Whole Milk']);
  });

  it('accepts singular and plural, any case', async () => {
    renderShop();
    await searchEverything();

    searchFor('  FRUIT ');
    await shows('3 products in Fruits');
    searchFor('vegetable');
    await shows('2 products in Vegetables');
  });

  it('offers the plain text search instead', async () => {
    renderShop();
    await searchEverything();
    searchFor('cheese');
    await shows('2 products in Cheese');

    fireEvent.click(screen.getByRole('button', { name: 'Search for “cheese” in product names instead' }));

    await shows('1 product for “cheese”');
    expect(names()).toEqual(['Sharp Cheddar Cheese']);
    expect((screen.getByRole('radio', { name: 'All categories' }) as HTMLInputElement).checked).toBe(true);
  });

  it('combines with the other filters', async () => {
    renderShop();
    await searchEverything();
    searchFor('dairy');
    await shows('4 products in Dairy');

    fireEvent.click(screen.getByRole('button', { name: '$4 – $6' }));

    await shows('3 products in Dairy');
  });

  it("doesn't carry the category into the next search", async () => {
    const searchFn = renderShop();
    await searchEverything();
    searchFor('cheese');
    await shows('2 products in Cheese');

    searchFor('bread');

    await shows('1 product for “bread”');
    expect(lastSearch(searchFn)).toMatchObject({ query: 'bread', category: undefined });
    expect(screen.queryByText(/Showing the/)).toBeNull();
  });

  it('searches text that is no category name as before', async () => {
    renderShop();
    await searchEverything();

    searchFor('cheddar');

    await shows('1 product for “cheddar”');
    expect(screen.queryByText(/Showing the/)).toBeNull();
  });
});

describe('matchCategory', () => {
  it('matches names regardless of case, spacing and plural', async () => {
    const tree = await loadCategoryTree(stubListCategories);
    expect(matchCategory(tree, 'cheeses')?.name).toBe('Cheese');
    expect(matchCategory(tree, ' Fruit')?.name).toBe('Fruits');
    expect(matchCategory(tree, 'BAKERY')?.name).toBe('Bakery');
    expect(matchCategory(tree, 'dairies')?.name).toBe('Dairy');
    expect(matchCategory(tree, 'cheddar')).toBeUndefined();
    expect(matchCategory(tree, '')).toBeUndefined();
    expect(matchCategory(undefined, 'dairy')).toBeUndefined();
  });
});

describe('category filter', () => {
  it('filters by a top-level category, including its subcategories', async () => {
    const searchFn = renderShop();
    await searchEverything();

    fireEvent.click(screen.getByRole('radio', { name: 'Dairy' }));

    await shows('4 products for “o”');
    expect(names()).toEqual(['Fresh Mozzarella', 'Oat Milk', 'Sharp Cheddar Cheese', 'Whole Milk']);
    expect(lastSearch(searchFn)).toMatchObject({ category: '00000000-0000-4000-a000-000000000004', page: 1 });
  });

  it('filters by a subcategory, and back to everything', async () => {
    renderShop();
    await searchEverything();

    fireEvent.click(screen.getByRole('radio', { name: 'Fruits' }));
    await shows('3 products for “o”');
    fireEvent.click(screen.getByRole('radio', { name: 'All categories' }));
    await shows('11 products for “o”');
  });
});

describe('price filter', () => {
  it('applies a quick range and toggles it off', async () => {
    renderShop();
    await searchEverything();

    fireEvent.click(screen.getByRole('button', { name: 'Under $2' }));
    await shows('3 products for “o”');
    expect(names()).toEqual(['Baby Carrots', 'Broccoli Crowns', 'Organic Bananas']);

    fireEvent.click(screen.getByRole('button', { name: 'Under $2' }));
    await shows('11 products for “o”');
  });

  it('applies typed bounds', async () => {
    const searchFn = renderShop();
    await searchEverything();

    fireEvent.change(screen.getByLabelText('Minimum price'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Maximum price'), { target: { value: '5.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await shows('3 products for “o”');
    expect(lastSearch(searchFn)).toMatchObject({ priceMin: '4', priceMax: '5.5' });
    expect(screen.getByRole('button', { name: 'Remove filter: $4 – $5.5' })).toBeTruthy();
  });

  it("won't apply a minimum above the maximum or a malformed price", async () => {
    const searchFn = renderShop();
    await searchEverything();
    const before = searchFn.mock.calls.length;

    fireEvent.change(screen.getByLabelText('Minimum price'), { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText('Maximum price'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(screen.getByRole('alert').textContent).toMatch(/minimum must not be more than the maximum/);

    fireEvent.change(screen.getByLabelText('Maximum price'), { target: { value: '2.999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(screen.getByRole('alert').textContent).toMatch(/maximum as a price/);
    expect(searchFn.mock.calls.length).toBe(before);
  });
});

describe('brand filter', () => {
  it('lists the brands and filters by one', async () => {
    renderShop();
    await searchEverything();

    const select = screen.getByLabelText('Brand') as HTMLSelectElement;
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(9)); // "All brands" + 8
    fireEvent.change(select, { target: { value: 'CityBakery' } });

    await shows('2 products for “o”');
    expect(names()).toEqual(['Banana Nut Muffins', 'Sourdough Bread']);
  });
});

describe('sorting', () => {
  it('sorts by price both ways', async () => {
    renderShop();
    await searchEverything();
    const sort = screen.getByLabelText('Sort by');

    fireEvent.change(sort, { target: { value: 'price_asc' } });
    await waitFor(() => expect(names()[0]).toBe('Organic Bananas'));
    fireEvent.change(sort, { target: { value: 'price_desc' } });
    await waitFor(() => expect(names()[0]).toBe('Banana Nut Muffins'));
  });

  it('offers "Best match" only while there is a text search', async () => {
    renderShop();
    await shows('All 11 products');
    const options = () =>
      within(screen.getByLabelText('Sort by'))
        .getAllByRole('option')
        .map((o) => o.textContent);
    expect(options()).not.toContain('Best match');

    searchFor('o');
    await shows('11 products for “o”');
    expect(options()[0]).toBe('Best match');
  });
});

describe('combining and clearing filters', () => {
  it('combines filters with the search, and says when nothing matches', async () => {
    const searchFn = renderShop();
    await searchEverything();
    fireEvent.click(screen.getByRole('radio', { name: 'Produce' }));
    await shows('5 products for “o”');
    fireEvent.click(screen.getByRole('button', { name: '$2 – $4' }));
    await shows('2 products for “o”');
    expect(names()).toEqual(['Honeycrisp Apples', 'Strawberries']);

    searchFor('cheddar');
    await shows('No products match “cheddar” with these filters.');
    expect(lastSearch(searchFn)).toMatchObject({ query: 'cheddar', priceMin: '2', priceMax: '3.99' });
  });

  it('removes one filter from its chip, and all of them with "Clear all"', async () => {
    renderShop();
    await searchEverything();
    fireEvent.click(screen.getByRole('radio', { name: 'Dairy' }));
    fireEvent.click(screen.getByRole('button', { name: '$4 – $6' }));
    await shows('3 products for “o”');

    fireEvent.click(screen.getByRole('button', { name: 'Remove filter: $4 – $6' }));
    await shows('4 products for “o”');

    fireEvent.click(screen.getByRole('button', { name: '$4 – $6' }));
    await shows('3 products for “o”');
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    await shows('All 11 products');
    expect((screen.getByRole('radio', { name: 'All categories' }) as HTMLInputElement).checked).toBe(true);
  });

  it('works without a category list', async () => {
    render(<App search={stubSearchProducts} />);
    await shows('All 11 products');
    searchFor('o');
    await shows('11 products for “o”');

    expect(screen.queryByRole('radio', { name: 'All categories' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Under $2' })).toBeTruthy();
  });
});

describe('reset filters', () => {
  const reset = () => screen.getByRole('button', { name: 'Reset filters' }) as HTMLButtonElement;

  it('clears category, price, brand, sort and the search, showing every product', async () => {
    const searchFn = renderShop();
    await searchEverything();

    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'price_asc' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Produce' }));
    fireEvent.click(screen.getByRole('button', { name: '$2 – $4' }));
    fireEvent.change(screen.getByLabelText('Brand'), { target: { value: 'FreshFarms' } });
    await shows('1 product for “o”');

    fireEvent.click(reset());

    await shows('All 11 products');
    const after = lastSearch(searchFn);
    expect([after?.query, after?.category, after?.priceMin, after?.priceMax, after?.brand, after?.sort]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
    // The panel stays open for new filters.
    expect((screen.getByRole('radio', { name: 'All categories' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Sort by') as HTMLSelectElement).value).toBe('');
    expect(reset().disabled).toBe(true);
  });

  it('works for a sort order alone', async () => {
    renderShop();
    await shows('All 11 products');
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));

    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'price_desc' } });
    expect(reset().disabled).toBe(false);
    fireEvent.click(reset());

    expect((screen.getByLabelText('Sort by') as HTMLSelectElement).value).toBe('');
  });

  it('clears typed prices that were never applied', async () => {
    renderShop();
    await shows('All 11 products');
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));

    fireEvent.change(screen.getByLabelText('Minimum price'), { target: { value: '3' } });
    expect(reset().disabled).toBe(false);
    fireEvent.click(reset());

    expect((screen.getByLabelText('Minimum price') as HTMLInputElement).value).toBe('');
    expect(reset().disabled).toBe(true);
  });

  it('clears a category the search named, showing every product', async () => {
    renderShop();
    await searchEverything();
    searchFor('cheese');
    await shows('2 products in Cheese');

    fireEvent.click(reset());

    await shows('All 11 products');
    expect(screen.queryByText(/Showing the/)).toBeNull();
  });

  it('"Clear all" next to the chips does the same', async () => {
    renderShop();
    await searchEverything();
    searchFor('dairy');
    await shows('4 products in Dairy');

    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));

    await shows('All 11 products');
  });

  it('removing the named category searches the text instead', async () => {
    renderShop();
    await searchEverything();
    searchFor('cheese');
    await shows('2 products in Cheese');

    fireEvent.click(screen.getByRole('button', { name: 'Remove filter: Cheese' }));

    await shows('1 product for “cheese”');
  });
});

describe('the Filters button', () => {
  it('opens the filters without a search, and filters the whole catalog', async () => {
    const searchFn = renderShop();
    await shows('All 11 products');
    expect(screen.queryByRole('complementary', { name: 'Filters' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Dairy' }));

    await shows('4 products');
    expect(names()).toEqual(['Fresh Mozzarella', 'Oat Milk', 'Sharp Cheddar Cheese', 'Whole Milk']);
    expect(lastSearch(searchFn)?.query).toBeUndefined();
  });

  it('counts the filters that are on, and hides the panel again', async () => {
    renderShop();
    await shows('All 11 products');
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'Under $2' }));
    await shows('3 products');

    const button = screen.getByRole('button', { name: /Hide filters/ });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.textContent).toContain('1');
    fireEvent.click(button);

    expect(screen.queryByRole('complementary', { name: 'Filters' })).toBeNull();
    // The filter still applies, and its chip shows with the panel closed.
    expect(screen.getByText('3 products')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove filter: Under $2' })).toBeTruthy();
  });

  it('shows the panel after a search, and a new search reopens it if it was hidden', async () => {
    renderShop();
    await searchEverything();
    fireEvent.click(screen.getByRole('button', { name: /Hide filters/ }));
    expect(screen.queryByRole('complementary', { name: 'Filters' })).toBeNull();

    searchFor('bread');

    await shows('1 product for “bread”');
    expect(screen.getByRole('complementary', { name: 'Filters' })).toBeTruthy();
  });
});

describe('searching for a brand name', () => {
  it('"oatly" shows the brand’s products, with the brand filter set', async () => {
    const searchFn = renderShop();
    await searchEverything();
    await waitFor(() => expect(within(screen.getByLabelText('Brand')).getAllByRole('option')).toHaveLength(9));

    searchFor('oatly');

    await shows('1 product from Oatly');
    expect(names()).toEqual(['Oat Milk']);
    expect(lastSearch(searchFn)).toMatchObject({ query: undefined, brand: 'Oatly' });
    expect((screen.getByLabelText('Brand') as HTMLSelectElement).value).toBe('Oatly');
    expect(screen.getByText(/Showing products from Oatly/)).toBeTruthy();
  });

  it('ignores case, spaces and punctuation', async () => {
    renderShop();
    await searchEverything();
    await waitFor(() => expect(within(screen.getByLabelText('Brand')).getAllByRole('option')).toHaveLength(9));

    searchFor('City Bakery');

    await shows('2 products from CityBakery');
    expect(names()).toEqual(['Banana Nut Muffins', 'Sourdough Bread']);
  });

  it('combines with other filters, and Reset clears the brand too', async () => {
    renderShop();
    await searchEverything();
    await waitFor(() => expect(within(screen.getByLabelText('Brand')).getAllByRole('option')).toHaveLength(9));
    searchFor('freshfarms');
    await shows('2 products from FreshFarms');

    fireEvent.click(screen.getByRole('button', { name: 'Under $2' }));
    await shows('1 product from FreshFarms');
    expect(names()).toEqual(['Organic Bananas']);

    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    await shows('All 11 products');
  });

  it('choosing "All brands" searches the words as text instead', async () => {
    renderShop();
    await searchEverything();
    await waitFor(() => expect(within(screen.getByLabelText('Brand')).getAllByRole('option')).toHaveLength(9));
    searchFor('oatly');
    await shows('1 product from Oatly');

    fireEvent.change(screen.getByLabelText('Brand'), { target: { value: '' } });

    await shows('No products match “oatly”.');
  });

  it("doesn't carry the brand into the next search", async () => {
    const searchFn = renderShop();
    await searchEverything();
    await waitFor(() => expect(within(screen.getByLabelText('Brand')).getAllByRole('option')).toHaveLength(9));
    searchFor('oatly');
    await shows('1 product from Oatly');

    searchFor('bread');

    await shows('1 product for “bread”');
    expect(lastSearch(searchFn)?.brand).toBeUndefined();
  });

  it('matchBrand ignores case and spaces but needs the whole name', async () => {
    const tree = await loadCategoryTree(stubListCategories);
    expect(matchCategory(tree, 'milk')?.name).toBe('Milk');
    expect(matchBrand(['Milk Co'], 'milkco')).toBe('Milk Co');
    expect(matchBrand(['Oatly'], 'oat')).toBeUndefined();
  });
});

describe('clearing the search box', () => {
  it('shows every product again at once, without pressing Search', async () => {
    renderShop();
    await searchEverything();
    fireEvent.click(screen.getByRole('button', { name: 'Under $2' }));
    await shows('3 products for “o”');

    // What the box's × does: empties it, firing an input event.
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });

    await shows('All 11 products');
    expect(screen.queryByRole('complementary', { name: 'Filters' })).toBeNull();
  });

  it('also when the text is deleted down to spaces', async () => {
    renderShop();
    await searchEverything();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '   ' } });

    await shows('All 11 products');
  });

  it('keeps the results while typing a new search, until Search is pressed', async () => {
    const searchFn = renderShop();
    await searchEverything();
    const before = searchFn.mock.calls.length;

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'bre' } });

    expect(screen.getByText('11 products for “o”')).toBeTruthy();
    expect(searchFn.mock.calls.length).toBe(before);
  });
});
