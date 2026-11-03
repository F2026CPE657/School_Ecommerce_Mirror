// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubSearchProducts } from '../src/api.ts';
import { AuthRequestError } from '../src/auth-api.ts';
import type { AuthApi, Session } from '../src/auth-api.ts';
import { Storefront } from '../src/Storefront.tsx';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const USER = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'ada@example.com',
  displayName: 'Ada',
  emailVerified: false,
  contactPhone: null,
  createdAt: '2026-11-03T00:00:00Z',
};
const SESSION: Session = { accessToken: 'acc', refreshToken: 'ref', expiresIn: 900, user: USER };

function fakeApi(overrides: Partial<AuthApi> = {}): AuthApi {
  return {
    register: vi.fn(async () => USER),
    login: vi.fn(async () => SESSION),
    logout: vi.fn(async () => undefined),
    refresh: vi.fn(async () => SESSION),
    ...overrides,
  };
}

const EMPTY_CART = { cartId: 'c', status: 'ACTIVE' as const, items: [], subtotal: '0.00', itemCount: 0 };
// Stable, so the page doesn't rebuild its cart client on every render.
const noCart = () => ({
  get: async () => EMPTY_CART,
  add: async () => EMPTY_CART,
  setQuantity: async () => EMPTY_CART,
  remove: async () => EMPTY_CART,
});

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

function fillRegistration(password = 'Gr33n!Tea') {
  type('Name', 'Ada');
  type('Email', 'ada@example.com');
  type('Password', password);
  type('Confirm password', password);
}

describe('sign in', () => {
  it('signs in and greets the user', async () => {
    const api = fakeApi();
    render(<Storefront search={stubSearchProducts} cart={noCart} auth={api} initialSession={undefined} />);

    click('Sign in');
    type('Email', ' ada@example.com ');
    type('Password', 'secret');
    click('Sign in');

    expect(await screen.findByText('Hi, Ada')).toBeTruthy();
    expect(api.login).toHaveBeenCalledWith({ email: 'ada@example.com', password: 'secret' });
    expect(JSON.parse(sessionStorage.getItem('freshcart.session')!)).toEqual(SESSION);
  });

  it('shows the error and clears the password on a failed sign in', async () => {
    const api = fakeApi({
      login: vi.fn(async () => {
        throw new AuthRequestError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');
      }),
    });
    render(<Storefront search={stubSearchProducts} cart={noCart} auth={api} initialSession={undefined} />);

    click('Sign in');
    type('Email', 'ada@example.com');
    type('Password', 'wrong');
    click('Sign in');

    expect((await screen.findByRole('alert')).textContent).toBe('Incorrect email or password.');
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
  });

  it('signs out', async () => {
    const api = fakeApi();
    render(<Storefront search={stubSearchProducts} cart={noCart} auth={api} initialSession={SESSION} />);

    click('Sign out');

    expect(await screen.findByRole('button', { name: 'Create account' })).toBeTruthy();
    expect(api.logout).toHaveBeenCalledWith(SESSION);
  });
});

describe('create account', () => {
  it('keeps the button disabled until the password meets every rule and matches', () => {
    render(<Storefront search={stubSearchProducts} cart={noCart} auth={fakeApi()} initialSession={undefined} />);
    click('Create account');

    fillRegistration('weak');
    expect((screen.getByRole('button', { name: 'Create account' }) as HTMLButtonElement).disabled).toBe(true);

    fillRegistration();
    type('Confirm password', 'Gr33n!Tex');
    expect(screen.getByText("Passwords don't match")).toBeTruthy();

    type('Confirm password', 'Gr33n!Tea');
    expect((screen.getByRole('button', { name: 'Create account' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('registers, then offers sign in with the email filled in', async () => {
    const api = fakeApi();
    render(<Storefront search={stubSearchProducts} cart={noCart} auth={api} initialSession={undefined} />);
    click('Create account');

    fillRegistration();
    click('Create account');

    expect(await screen.findByText(/Account created/)).toBeTruthy();
    expect(api.register).toHaveBeenCalledWith({ displayName: 'Ada', email: 'ada@example.com', password: 'Gr33n!Tea' });
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('ada@example.com');
  });

  it('shows server field errors beside their fields', async () => {
    const api = fakeApi({
      register: vi.fn(async () => {
        throw new AuthRequestError(409, 'EMAIL_ALREADY_EXISTS', 'An account with that email already exists.', {});
      }),
    });
    render(<Storefront search={stubSearchProducts} cart={noCart} auth={api} initialSession={undefined} />);
    click('Create account');

    fillRegistration();
    click('Create account');

    expect((await screen.findByRole('alert')).textContent).toMatch(/already exists/);
  });
});
