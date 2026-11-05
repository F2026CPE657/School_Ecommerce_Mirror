import { describe, expect, it, vi } from 'vitest';

import { CartRequestError, httpCartApi, localTokenStore } from '../src/cart-api.ts';
import type { Cart, TokenStore } from '../src/cart-api.ts';

const CART: Cart = {
  cartId: '22222222-2222-4222-8222-222222222222',
  status: 'ACTIVE',
  items: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      productId: '00000000-0000-4000-b000-000000000008',
      name: 'Sharp Cheddar Cheese',
      quantity: 2,
      unitPriceSnapshot: '4.99',
      lineTotal: '9.98',
    },
  ],
  subtotal: '9.98',
  itemCount: 2,
};

function memoryTokens(initial?: string): TokenStore & { value: string | undefined } {
  return {
    value: initial,
    get() {
      return this.value;
    },
    set(token) {
      this.value = token;
    },
  };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

type Call = [url: string, init: RequestInit];

function calls(fetchFn: ReturnType<typeof vi.fn>): Call[] {
  return fetchFn.mock.calls as Call[];
}

describe('httpCartApi', () => {
  it('as a new guest, sends no credentials and keeps the token it is issued', async () => {
    const tokens = memoryTokens();
    const fetchFn = vi.fn(async () => json(200, CART, { 'X-Cart-Session-Token': 'guest-1' }));
    const api = httpCartApi({ accessToken: () => undefined, tokens, fetch: fetchFn });

    expect(await api.get()).toEqual(CART);
    expect(calls(fetchFn)[0]).toEqual(['/api/cart', { method: 'GET', headers: {}, body: undefined }]);
    expect(tokens.value).toBe('guest-1');
  });

  it('sends the guest token, and the access token when signed in', async () => {
    const fetchFn = vi.fn(async () => json(201, CART));
    const api = httpCartApi({ accessToken: () => 'acc', tokens: memoryTokens('guest-1'), fetch: fetchFn });

    await api.add(CART.items[0]!.productId, 2);
    const [url, init] = calls(fetchFn)[0]!;
    expect(url).toBe('/api/cart/items');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer acc',
      'X-Cart-Session-Token': 'guest-1',
    });
    expect(init.body).toBe(JSON.stringify({ productId: CART.items[0]!.productId, quantity: 2 }));
  });

  it('updates and removes by item id', async () => {
    const fetchFn = vi.fn(async () => json(200, CART));
    const api = httpCartApi({ accessToken: () => undefined, tokens: memoryTokens('g'), fetch: fetchFn });

    await api.setQuantity('item-1', 3);
    await api.remove('item-1');
    expect(calls(fetchFn).map(([url, init]) => [init.method, url, init.body])).toEqual([
      ['PATCH', '/api/cart/items/item-1', JSON.stringify({ quantity: 3 })],
      ['DELETE', '/api/cart/items/item-1', undefined],
    ]);
  });

  it('forgets the guest token once the guest cart has been merged', async () => {
    const tokens = memoryTokens('guest-1');
    const fetchFn = vi.fn(async () => json(200, { ...CART, merge: { merged: true, adjustedProductIds: [] } }));

    await httpCartApi({ accessToken: () => 'acc', tokens, fetch: fetchFn }).get();
    expect(tokens.value).toBeUndefined();
  });

  it('refreshes an expired access token once and retries', async () => {
    let token = 'old';
    const fetchFn = vi.fn(async (_url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      (init?.headers as Record<string, string>).Authorization === 'Bearer old'
        ? json(401, { error: { code: 'UNAUTHORIZED', message: 'x', details: {} } })
        : json(200, CART),
    );
    const refreshAccessToken = vi.fn(async () => (token = 'new'));
    const api = httpCartApi({ accessToken: () => token, refreshAccessToken, tokens: memoryTokens(), fetch: fetchFn });

    expect(await api.get()).toEqual(CART);
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('gives up when the refresh fails', async () => {
    const fetchFn = vi.fn(async () => json(401, { error: { code: 'UNAUTHORIZED', message: 'x', details: {} } }));
    const api = httpCartApi({
      accessToken: () => 'old',
      refreshAccessToken: async () => undefined,
      tokens: memoryTokens(),
      fetch: fetchFn,
    });

    await expect(api.get()).rejects.toThrow('Your session has expired. Sign in again.');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('says how many are left on INSUFFICIENT_INVENTORY', async () => {
    const fetchFn = vi.fn(async () =>
      json(409, { error: { code: 'INSUFFICIENT_INVENTORY', message: 'x', details: { available: 3 } } }),
    );
    const err = await httpCartApi({ accessToken: () => undefined, tokens: memoryTokens('g'), fetch: fetchFn })
      .add('p', 5)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CartRequestError);
    expect(err).toMatchObject({ code: 'INSUFFICIENT_INVENTORY', available: 3, message: 'Only 3 left in stock.' });
  });

  it('keeps a token issued on a failed request', async () => {
    const tokens = memoryTokens();
    const fetchFn = vi.fn(async () =>
      json(403, { error: { code: 'FORBIDDEN', message: 'x', details: {} } }, { 'X-Cart-Session-Token': 'guest-2' }),
    );

    await expect(httpCartApi({ accessToken: () => undefined, tokens, fetch: fetchFn }).remove('x')).rejects.toThrow(
      /no longer in your cart/,
    );
    expect(tokens.value).toBe('guest-2');
  });

  it('says the cart is unavailable on a 5xx or a network failure', async () => {
    const down = vi.fn(async () => new Response('Bad Gateway', { status: 502 }));
    await expect(httpCartApi({ accessToken: () => undefined, tokens: memoryTokens(), fetch: down }).get()).rejects.toThrow(
      /having trouble/,
    );

    const offline = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(
      httpCartApi({ accessToken: () => undefined, tokens: memoryTokens(), fetch: offline }).get(),
    ).rejects.toMatchObject({ status: 0 });
  });
});

describe('localTokenStore', () => {
  it('falls back to memory when storage throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => undefined,
    } as unknown as Storage;
    const store = localTokenStore(broken);

    store.set('t');
    expect(store.get()).toBe('t');
  });
});
