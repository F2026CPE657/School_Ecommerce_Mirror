// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { STUB_PRODUCTS, stubSearchProducts } from '../src/api.ts';
import type { AuthApi } from '../src/auth-api.ts';
import { CartRequestError } from '../src/cart-api.ts';
import type { Cart, CartApi, CartItem } from '../src/cart-api.ts';
import { Storefront } from '../src/Storefront.tsx';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const auth: AuthApi = {
  register: async () => {
    throw new Error('unused');
  },
  login: async () => {
    throw new Error('unused');
  },
  logout: async () => undefined,
  refresh: async () => {
    throw new Error('unused');
  },
};

/** A cart service in memory, with the stub catalog's prices and a stock limit. */
function memoryCart({ stock = 10, initial = [] as CartItem[] } = {}) {
  let items = [...initial];
  let next = 1;
  const snapshot = (): Cart => {
    const subtotal = items.reduce((sum, i) => sum + Number(i.lineTotal), 0);
    return {
      cartId: 'cart-1',
      status: 'ACTIVE',
      items: items.map((i) => ({ ...i })),
      subtotal: subtotal.toFixed(2),
      itemCount: items.reduce((n, i) => n + i.quantity, 0),
    };
  };
  const line = (i: CartItem, quantity: number): CartItem => ({
    ...i,
    quantity,
    lineTotal: (Number(i.unitPriceSnapshot) * quantity).toFixed(2),
  });
  const tooMany = () => new CartRequestError(409, 'INSUFFICIENT_INVENTORY', `Only ${stock} left in stock.`, stock);

  const api: CartApi = {
    get: async () => snapshot(),
    async add(productId, quantity) {
      const product = STUB_PRODUCTS.find((p) => p.id === productId)!;
      const existing = items.find((i) => i.productId === productId);
      const total = (existing?.quantity ?? 0) + quantity;
      if (total > stock) throw tooMany();
      if (existing) items = items.map((i) => (i === existing ? line(i, total) : i));
      else {
        const fresh = { id: `item-${next++}`, productId, name: product.name, unitPriceSnapshot: product.price };
        items = [...items, line({ ...fresh, quantity: 0, lineTotal: '0' }, quantity)];
      }
      return snapshot();
    },
    async setQuantity(itemId, quantity) {
      if (quantity > stock) throw tooMany();
      items = items.map((i) => (i.id === itemId ? line(i, quantity) : i));
      return snapshot();
    },
    async remove(itemId) {
      items = items.filter((i) => i.id !== itemId);
      return snapshot();
    },
  };
  return api;
}

const CHEDDAR: CartItem = {
  id: 'item-c',
  productId: STUB_PRODUCTS[7]!.id,
  name: 'Sharp Cheddar Cheese',
  quantity: 2,
  unitPriceSnapshot: '4.99',
  lineTotal: '9.98',
};

function renderWith(api: CartApi) {
  // A stable factory, so the page builds its cart client once.
  const make = () => api;
  render(<Storefront search={stubSearchProducts} auth={auth} cart={make} initialSession={undefined} />);
}

function cartButton() {
  return screen.getByRole('button', { name: /^Cart,/ });
}

describe('adding from the product list', () => {
  it('adds a product and updates the cart count', async () => {
    renderWith(memoryCart());
    await waitFor(() => expect(cartButton().getAttribute('aria-label')).toBe('Cart, 0 items'));

    fireEvent.click(await screen.findByRole('button', { name: 'Add Organic Bananas to cart' }));

    expect(await screen.findByRole('button', { name: 'Add Organic Bananas to cart' })).toBeTruthy();
    await waitFor(() => expect(cartButton().getAttribute('aria-label')).toBe('Cart, 1 item'));
    expect(screen.getByText('Added ✓')).toBeTruthy();
  });

  it("can't add an out-of-stock product", async () => {
    renderWith(memoryCart());

    const button = (await screen.findByRole('button', { name: 'Add Strawberries to cart' })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it('shows the stock error on the card', async () => {
    renderWith(memoryCart({ stock: 0 }));

    fireEvent.click(await screen.findByRole('button', { name: 'Add Organic Bananas to cart' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Only 0 left in stock.');
  });
});

describe('the cart page', () => {
  async function openCart() {
    await waitFor(() => expect(cartButton().getAttribute('aria-label')).not.toBe('Cart, 0 items'));
    fireEvent.click(cartButton());
    return screen.findByRole('heading', { name: 'Your cart' });
  }

  it('shows each line, its total and the subtotal', async () => {
    renderWith(memoryCart({ initial: [CHEDDAR] }));
    await openCart();

    expect(screen.getByRole('heading', { name: 'Sharp Cheddar Cheese' })).toBeTruthy();
    expect(screen.getByText('$4.99 each')).toBeTruthy();
    expect(screen.getByText('Subtotal (2 items)')).toBeTruthy();
    expect(screen.getAllByText('$9.98')).toHaveLength(2);
  });

  it('changes the quantity with + and −', async () => {
    renderWith(memoryCart({ initial: [CHEDDAR] }));
    await openCart();

    fireEvent.click(screen.getByRole('button', { name: 'Increase Sharp Cheddar Cheese' }));
    expect(await screen.findByText('Subtotal (3 items)')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Decrease Sharp Cheddar Cheese' }));
    expect(await screen.findByText('Subtotal (2 items)')).toBeTruthy();
  });

  it('sets a typed quantity on Enter', async () => {
    renderWith(memoryCart({ initial: [CHEDDAR] }));
    await openCart();

    const box = screen.getByRole('spinbutton', { name: 'Sharp Cheddar Cheese quantity' });
    fireEvent.change(box, { target: { value: '5' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(await screen.findByText('Subtotal (5 items)')).toBeTruthy();
    expect(screen.getAllByText('$24.95')).toHaveLength(2);
  });

  it('shows the stock limit and puts the quantity back', async () => {
    renderWith(memoryCart({ stock: 2, initial: [CHEDDAR] }));
    await openCart();

    fireEvent.click(screen.getByRole('button', { name: 'Increase Sharp Cheddar Cheese' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Only 2 left in stock.');
    expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('2');
  });

  it('removes a line, then says the cart is empty', async () => {
    renderWith(memoryCart({ initial: [CHEDDAR] }));
    await openCart();

    fireEvent.click(screen.getByRole('button', { name: 'Remove Sharp Cheddar Cheese from cart' }));

    expect(await screen.findByText('Your cart is empty.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start shopping' }));
    expect(await screen.findByRole('searchbox')).toBeTruthy();
  });

  it('offers to retry when the cart fails to load', async () => {
    let fail = true;
    const api = memoryCart({ initial: [CHEDDAR] });
    const flaky: CartApi = {
      ...api,
      get: async () => {
        if (fail) throw new CartRequestError(502, 'DEPENDENCY_UNAVAILABLE', 'The cart is having trouble right now.');
        return api.get();
      },
    };
    renderWith(flaky);
    fireEvent.click(cartButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/having trouble/);
    fail = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('heading', { name: 'Sharp Cheddar Cheese' })).toBeTruthy();
  });
});
