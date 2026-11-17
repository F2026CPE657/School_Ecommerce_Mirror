// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiRequestError, stubGetProduct, stubListCategories, stubSearchProducts } from '../src/api.ts';
import type { GetProduct } from '../src/api.ts';
import { App } from '../src/App.tsx';

afterEach(cleanup);

function renderShop(details: GetProduct = stubGetProduct) {
  render(<App search={stubSearchProducts} categories={stubListCategories} details={details} />);
}

function dialog() {
  return screen.getByRole('dialog');
}

async function openByName(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }));
  return screen.findByRole('dialog', { name });
}

describe('product details', () => {
  it('opens from the product name, with the description and details', async () => {
    renderShop();

    const d = await openByName('Sharp Cheddar Cheese');

    expect(await within(d).findByText('Aged sharp cheddar, 8 oz block.')).toBeTruthy();
    expect(within(d).getByRole('heading', { name: 'Description' })).toBeTruthy();
    expect(within(d).getByText('Cheese')).toBeTruthy(); // category
    expect(within(d).getByText('PRD-0008')).toBeTruthy(); // product code
    expect(within(d).getAllByText('Tillamook').length).toBeGreaterThan(0);
    expect(within(d).getByText('$4.99')).toBeTruthy();
    expect(within(d).getByText('In stock')).toBeTruthy();
  });

  it('opens from the picture too', async () => {
    renderShop();
    await screen.findByText('All 11 products');
    const card = screen.getByRole('heading', { name: 'Whole Milk' }).closest('li')!;

    fireEvent.click(card.querySelector('.card-open')!);

    expect(await screen.findByRole('dialog', { name: 'Whole Milk' })).toBeTruthy();
    expect(await screen.findByText('One gallon of vitamin D whole milk.')).toBeTruthy();
  });

  it('says when stock is low or gone', async () => {
    const lowStock: GetProduct = async (id) => ({ ...(await stubGetProduct(id)), inventoryCount: 3 });
    renderShop(lowStock);
    await openByName('Oat Milk');
    expect(await within(dialog()).findByText('Only 3 left')).toBeTruthy();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }));

    await openByName('Strawberries');
    expect(await within(dialog()).findByText('Out of stock')).toBeTruthy();
  });

  it('closes with ×, Escape, or a click outside, and focus returns to the card', async () => {
    renderShop();
    const name = await screen.findByRole('button', { name: 'Oat Milk' });
    name.focus();

    fireEvent.click(name);
    await screen.findByRole('dialog');
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Close' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(name);

    fireEvent.click(name);
    await screen.findByRole('dialog');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(name);
    await screen.findByRole('dialog');
    fireEvent.click(document.querySelector('.dialog-backdrop')!);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("doesn't close on a click inside the window", async () => {
    renderShop();
    const d = await openByName('Oat Milk');
    await within(d).findByText(/oat milk, dairy free/);

    fireEvent.click(within(d).getByRole('heading', { name: 'Description' }));

    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('switches between images when there are several', async () => {
    const twoImages: GetProduct = async (id) => ({
      ...(await stubGetProduct(id)),
      images: [
        { id: 'a', url: '/images/products/banana.jpeg', sortOrder: 0 },
        { id: 'b', url: '/images/products/banana-2.jpeg', sortOrder: 1 },
      ],
    });
    renderShop(twoImages);
    const d = await openByName('Organic Bananas');

    const second = await within(d).findByRole('button', { name: 'Image 2 of 2' });
    fireEvent.click(second);

    expect(second.getAttribute('aria-pressed')).toBe('true');
    expect(within(d).getByRole('img', { name: 'Organic Bananas' }).getAttribute('src')).toBe(
      '/images/products/banana-2.jpeg',
    );
  });

  it('shows an error with a retry when the details fail to load', async () => {
    let fail = true;
    const flaky: GetProduct = vi.fn(async (id: string) => {
      if (fail) throw new ApiRequestError(502, 'DEPENDENCY_UNAVAILABLE', 'Product search is unavailable.');
      return stubGetProduct(id);
    });
    renderShop(flaky);
    const d = await openByName('Oat Milk');

    expect((await within(d).findByRole('alert')).textContent).toMatch(/unavailable/);
    fail = false;
    fireEvent.click(within(d).getByRole('button', { name: 'Try again' }));

    expect(await within(d).findByText(/oat milk, dairy free/)).toBeTruthy();
  });

  it("cards don't open without a details call", async () => {
    render(<App search={stubSearchProducts} />);
    await screen.findByText('All 11 products');

    expect(screen.queryByRole('button', { name: 'Oat Milk' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Oat Milk' })).toBeTruthy();
  });
});

describe('the cart in the details window', () => {
  it('adds from the window, and the window and card show the same quantity', async () => {
    const lines = new Map<string, { itemId: string; quantity: number }>();
    const cart = {
      lines,
      add: vi.fn(async () => undefined),
      setQuantity: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
    };
    const { rerender } = render(
      <App search={stubSearchProducts} categories={stubListCategories} details={stubGetProduct} cart={cart} />,
    );
    const d = await openByName('Oat Milk');

    fireEvent.click(within(d).getByRole('button', { name: 'Add Oat Milk to cart' }));
    await waitFor(() => expect(cart.add).toHaveBeenCalledWith(expect.objectContaining({ name: 'Oat Milk' })));

    // The cart now has 2 (as Storefront would pass it after the change).
    const next = { ...cart, lines: new Map([['00000000-0000-4000-b000-000000000007', { itemId: 'i7', quantity: 2 }]]) };
    rerender(<App search={stubSearchProducts} categories={stubListCategories} details={stubGetProduct} cart={next} />);

    const groups = screen.getAllByRole('group', { name: 'Oat Milk in cart' });
    expect(groups).toHaveLength(2); // the card and the window
    expect(groups.map((g) => g.querySelector('strong')?.textContent)).toEqual(['2', '2']);
  });
});
