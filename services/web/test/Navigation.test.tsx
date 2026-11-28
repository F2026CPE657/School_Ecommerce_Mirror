// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { stubListCategories, stubSearchProducts } from '../src/api.ts';
import type { AuthApi, Session } from '../src/auth-api.ts';
import type { Cart } from '../src/cart-api.ts';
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

const CART: Cart = { cartId: 'c', status: 'ACTIVE', items: [], subtotal: '0.00', itemCount: 0 };
// Stable, so the page builds its clients once.
const cart = () => ({
  get: async () => CART,
  add: async () => CART,
  setQuantity: async () => CART,
  remove: async () => CART,
});
const checkout = () => ({
  savedAddresses: async () => [],
  submitAddress: async () => undefined,
  paymentMethods: async () => [],
  selectPayment: async () => ({ method: 'CARD' as const, brand: null, last4: null }),
  summary: async () => {
    throw new Error('unused');
  },
  confirm: async () => {
    throw new Error('unused');
  },
  listOrders: async () => ({ orders: [], page: 1, pageSize: 10, totalItems: 0, totalPages: 0 }),
  getOrder: async () => {
    throw new Error('unused');
  },
});

const SESSION: Session = {
  accessToken: 'a',
  refreshToken: 'r',
  expiresIn: 900,
  user: {
    id: 'u',
    email: 'ada@example.com',
    displayName: 'Ada',
    emailVerified: true,
    contactPhone: null,
    createdAt: '',
  },
};

function renderSite(session?: Session) {
  render(
    <Storefront
      search={stubSearchProducts}
      categories={stubListCategories}
      auth={auth}
      cart={cart}
      checkout={checkout}
      initialSession={session}
    />,
  );
  return within(screen.getByRole('navigation', { name: 'Main' }));
}

describe('navigation bar', () => {
  it('has the logo, Shop, the account buttons and the cart for a guest', async () => {
    const nav = renderSite();

    expect(nav.getByRole('button', { name: 'FreshCart home' })).toBeTruthy();
    expect(nav.getByRole('button', { name: 'Shop' }).getAttribute('aria-current')).toBe('page');
    expect(nav.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(nav.getByRole('button', { name: 'Create account' })).toBeTruthy();
    expect(nav.queryByRole('button', { name: 'My orders' })).toBeNull();
    expect(await nav.findByRole('button', { name: 'Cart, 0 items' })).toBeTruthy();
  });

  it('shows My orders and the user once signed in', async () => {
    const nav = renderSite(SESSION);

    expect(nav.getByText('Hi, Ada')).toBeTruthy();
    expect(nav.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    fireEvent.click(nav.getByRole('button', { name: 'My orders' }));

    expect(await screen.findByRole('heading', { name: 'Your orders' })).toBeTruthy();
    expect(nav.getByRole('button', { name: 'My orders' }).getAttribute('aria-current')).toBe('page');
    expect(nav.getByRole('button', { name: 'Shop' }).getAttribute('aria-current')).toBeNull();
  });

  it('goes back to the shop from the logo', async () => {
    const nav = renderSite();
    fireEvent.click(nav.getByRole('button', { name: 'Cart, 0 items' }));
    expect(await screen.findByRole('heading', { name: 'Your cart' })).toBeTruthy();
    expect(nav.getByRole('button', { name: 'Cart, 0 items' }).getAttribute('aria-current')).toBe('page');

    fireEvent.click(nav.getByRole('button', { name: 'FreshCart home' }));

    expect(await screen.findByRole('searchbox', { name: 'Search products' })).toBeTruthy();
  });

  it('hides Sign in and Create account on the sign-in page', () => {
    const nav = renderSite();
    fireEvent.click(nav.getByRole('button', { name: 'Sign in' }));

    expect(nav.queryByRole('button', { name: 'Create account' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy();
  });
});

describe('the Shop button', () => {
  it('opens a fresh shop page, even from the shop page itself', async () => {
    const nav = renderSite();
    await screen.findByText('All 11 products');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'o' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('11 products for “o”');
    fireEvent.click(screen.getByRole('button', { name: 'Under $2' }));
    await screen.findByText('3 products for “o”');

    fireEvent.click(nav.getByRole('button', { name: 'Shop' }));

    expect(await screen.findByText('All 11 products')).toBeTruthy();
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
    expect(screen.queryByRole('complementary', { name: 'Filters' })).toBeNull();
  });
});

describe('the search box in the navigation bar', () => {
  function search(text: string) {
    const nav = within(screen.getByRole('navigation', { name: 'Main' }));
    fireEvent.change(nav.getByRole('searchbox', { name: 'Search products' }), { target: { value: text } });
    fireEvent.click(nav.getByRole('button', { name: 'Search' }));
  }

  it('is in the navigation bar, and the only search box on the page', async () => {
    renderSite();
    await screen.findByText('All 11 products');

    expect(screen.getAllByRole('searchbox')).toHaveLength(1);
    expect(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('searchbox', { name: 'Search products' }),
    ).toBeTruthy();
  });

  it('searches the shop, category names included', async () => {
    renderSite();
    await screen.findByText('All 11 products');
    // Wait for the category list, so "cheese" is recognised.
    search('o');
    await screen.findByRole('radio', { name: 'Cheese' });

    search('cheese');

    expect(await screen.findByText('2 products in Cheese')).toBeTruthy();
  });

  it('searches the same words again after they were changed elsewhere', async () => {
    renderSite();
    await screen.findByText('All 11 products');
    search('bread');
    await screen.findByText('1 product for “bread”');
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    await screen.findByText('All 11 products');

    search('bread');

    expect(await screen.findByText('1 product for “bread”')).toBeTruthy();
  });

  it('clears the search when the box is emptied', async () => {
    renderSite();
    await screen.findByText('All 11 products');
    search('bread');
    await screen.findByText('1 product for “bread”');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });

    expect(await screen.findByText('All 11 products')).toBeTruthy();
  });

  it('from another page, recognises a category name as the shop opens', async () => {
    const nav = renderSite();
    fireEvent.click(nav.getByRole('button', { name: 'Cart, 0 items' }));
    await screen.findByRole('heading', { name: 'Your cart' });

    search('cheese');

    expect(await screen.findByText('2 products in Cheese')).toBeTruthy();
  });

  it('from another page, goes to the shop with the results', async () => {
    const nav = renderSite();
    fireEvent.click(nav.getByRole('button', { name: 'Cart, 0 items' }));
    await screen.findByRole('heading', { name: 'Your cart' });

    search('bread');

    expect(await screen.findByText('1 product for “bread”')).toBeTruthy();
    expect(nav.getByRole('button', { name: 'Shop' }).getAttribute('aria-current')).toBe('page');
  });

  it('Reset filters and Shop empty it', async () => {
    const nav = renderSite();
    await screen.findByText('All 11 products');
    search('bread');
    await screen.findByText('1 product for “bread”');

    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');

    search('o');
    await screen.findByText('11 products for “o”');
    fireEvent.click(nav.getByRole('button', { name: 'Shop' }));
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
    expect(await screen.findByText('All 11 products')).toBeTruthy();
  });
});

describe('the profile link', () => {
  it('shows for a signed-in user and opens the profile', async () => {
    const profile = () => ({
      getProfile: async () => SESSION.user,
      updateProfile: async () => SESSION.user,
      listAddresses: async () => [],
      addAddress: async () => {
        throw new Error('unused');
      },
      updateAddress: async () => {
        throw new Error('unused');
      },
      deleteAddress: async () => undefined,
      verifyEmail: async () => undefined,
      resendVerification: async () => ({ status: 'verified' as const }),
    });
    render(
      <Storefront
        search={stubSearchProducts}
        categories={stubListCategories}
        auth={auth}
        cart={cart}
        checkout={checkout}
        profile={profile}
        initialSession={SESSION}
      />,
    );
    const nav = within(screen.getByRole('navigation', { name: 'Main' }));

    fireEvent.click(nav.getByRole('button', { name: 'Profile' }));

    expect(await screen.findByRole('heading', { name: 'Your profile' })).toBeTruthy();
    expect(nav.getByRole('button', { name: 'Profile' }).getAttribute('aria-current')).toBe('page');
  });

  it("isn't there for a guest", () => {
    const nav = renderSite();
    expect(nav.queryByRole('button', { name: 'Profile' })).toBeNull();
  });
});
