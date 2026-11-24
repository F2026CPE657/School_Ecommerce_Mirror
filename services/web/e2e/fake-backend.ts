import { test as base } from '@playwright/test';
import type { Page, Route } from '@playwright/test';

import { ApiRequestError, stubGetProduct, stubListCategories, stubSearchProducts, STUB_PRODUCTS } from '../src/api.ts';
import type { ProductSearch, ProductSort } from '../src/api.ts';

/**
 * A stand-in for the API gateway. Every request the page makes to /api is
 * caught in the browser (page.route) and answered here, so the tests need no
 * running services or database. It covers only what the tests use: the
 * catalog (ICD PCAT-EXT-01 search, -02 product details, -03 categories, all
 * answered by the stubs in src/api.ts), the guest cart (CART-EXT-01..04) and
 * login (AUTH-EXT-03). Responses follow the shapes in docs/openapi.
 *
 * Anything else gets a 501, so a test that strays outside this fake fails
 * loudly instead of hanging.
 */

export const TEST_USER = {
  email: 'shopper@example.com',
  password: 'Correct-Horse-9',
  displayName: 'Sam Shopper',
};

interface Line {
  /** The cart item's id; stays the same while the line exists. */
  id: string;
  productId: string;
  quantity: number;
}

export interface FakeBackend {
  /** Make GET /api/products answer 503 from now on. */
  failSearch(): void;
}

export async function useFakeBackend(page: Page): Promise<FakeBackend> {
  let searchDown = false;
  const lines: Line[] = [];
  let nextItem = 1;

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = request.method();

    if (method === 'GET' && path === '/products') {
      if (searchDown) return json(route, 503, error('SERVICE_UNAVAILABLE', 'Product search is down'));
      const param = (name: string) => url.searchParams.get(name) ?? undefined;
      const page = param('page');
      const pageSize = param('pageSize');
      const search: ProductSearch = {
        query: param('query'),
        category: param('category'),
        priceMin: param('priceMin'),
        priceMax: param('priceMax'),
        brand: param('brand'),
        sort: param('sort') as ProductSort | undefined,
        page: page ? Number(page) : undefined,
        pageSize: pageSize ? Number(pageSize) : undefined,
      };
      return answer(route, () => stubSearchProducts(search));
    }

    const productId = path.match(/^\/products\/([^/]+)$/)?.[1];
    if (method === 'GET' && productId) return answer(route, () => stubGetProduct(decodeURIComponent(productId)));

    if (method === 'GET' && path === '/categories') {
      // The service wraps the list ({ categories: [...] }); the stub returns it bare.
      const parentId = url.searchParams.get('parentId') ?? undefined;
      return answer(route, async () => ({ categories: await stubListCategories(parentId) }));
    }

    if (method === 'GET' && path === '/cart') return json(route, 200, cart(lines));

    if (method === 'POST' && path === '/cart/items') {
      const { productId, quantity } = request.postDataJSON() as { productId: string; quantity: number };
      const line = lines.find((l) => l.productId === productId);
      if (line) line.quantity += quantity;
      else lines.push({ id: `item-${nextItem++}`, productId, quantity });
      return json(route, 201, cart(lines));
    }

    const itemId = path.match(/^\/cart\/items\/([^/]+)$/)?.[1];
    const index = itemId ? lines.findIndex((l) => l.id === decodeURIComponent(itemId)) : -1;
    if (itemId && index < 0) return json(route, 403, error('FORBIDDEN', 'That item is not in your cart'));

    if (method === 'PATCH' && itemId) {
      lines[index]!.quantity = (request.postDataJSON() as { quantity: number }).quantity;
      return json(route, 200, cart(lines));
    }

    if (method === 'DELETE' && itemId) {
      lines.splice(index, 1);
      return json(route, 200, cart(lines));
    }

    if (method === 'POST' && path === '/auth/login') {
      const { email, password } = request.postDataJSON() as { email: string; password: string };
      if (email !== TEST_USER.email || password !== TEST_USER.password) {
        return json(route, 401, error('INVALID_CREDENTIALS', 'Invalid email or password'));
      }
      return json(route, 200, {
        accessToken: 'test-access-token',
        refreshToken: 'test-refresh-token',
        tokenType: 'Bearer',
        expiresIn: 900,
        user: {
          id: '00000000-0000-4000-a000-000000000001',
          email: TEST_USER.email,
          displayName: TEST_USER.displayName,
          emailVerified: true,
          contactPhone: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      });
    }

    return json(route, 501, error('NOT_IMPLEMENTED', `The fake backend has no ${method} ${path}`));
  });

  return {
    failSearch() {
      searchDown = true;
    },
  };
}

function json(route: Route, status: number, body: unknown) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

/** Answers with what a stub returns, or with the error it throws as the service would. */
async function answer(route: Route, stub: () => Promise<unknown>) {
  try {
    return await json(route, 200, await stub());
  } catch (err) {
    if (err instanceof ApiRequestError) return json(route, err.status, error(err.code ?? 'ERROR', err.message));
    throw err;
  }
}

function error(code: string, message: string) {
  return { error: { code, message } };
}

/** The cart as the Cart Service returns it (OpenAPI Cart). */
function cart(lines: Line[]) {
  const items = lines.map((line) => {
    const product = STUB_PRODUCTS.find((p) => p.id === line.productId);
    if (!product) throw new Error(`Unknown product ${line.productId}`);
    return {
      id: line.id,
      productId: line.productId,
      name: product.name,
      quantity: line.quantity,
      unitPriceSnapshot: product.price,
      lineTotal: cents(toCents(product.price) * line.quantity),
    };
  });
  return {
    cartId: 'cart-1',
    status: 'ACTIVE',
    items,
    subtotal: cents(items.reduce((sum, item) => sum + toCents(item.lineTotal), 0)),
    itemCount: items.reduce((n, item) => n + item.quantity, 0),
  };
}

const toCents = (amount: string) => Math.round(Number(amount) * 100);
const cents = (n: number) => (n / 100).toFixed(2);

/**
 * Playwright's `test`, with the fake backend installed before every test
 * (`auto: true`). A test that wants to change how it answers asks for the
 * `backend` fixture, e.g. `test('…', async ({ page, backend }) => …)`.
 */
export const test = base.extend<{ backend: FakeBackend }>({
  backend: [async ({ page }, use) => use(await useFakeBackend(page)), { auto: true }],
});
export { expect } from '@playwright/test';
