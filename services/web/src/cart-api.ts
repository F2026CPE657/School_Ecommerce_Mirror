/**
 * The page's calls to the Cart Service, through the gateway under /api/cart
 * (Cart ICD CART-EXT-01..04, docs/openapi/cart-service.yaml). FR-3.1–FR-3.6,
 * FR-3.12.
 *
 * Which cart a request acts on (Cart ICD §4): a signed-in user's, by their
 * access token; otherwise a guest's, by the X-Cart-Session-Token the service
 * issued. The client keeps the guest token and sends it on every request, also
 * after signing in, so the service merges the guest cart into the user's
 * (§4.1); once a merge is reported the token is spent and forgotten.
 */

import { AuthRequestError } from './auth-api.ts';
import { sendAsShopper } from './client.ts';
import type { ErrorBody, ShopperCredentials } from './client.ts';

export { formatMoney, localTokenStore } from './client.ts';
export type { TokenStore } from './client.ts';

/** A line in the cart (OpenAPI CartItem). Prices are decimal strings, e.g. "4.99". */
export interface CartItem {
  id: string;
  productId: string;
  /** The product's name when it was first added. */
  name: string;
  quantity: number;
  /** The price when it was first added. */
  unitPriceSnapshot: string;
  lineTotal: string;
}

/** The whole cart, as every /cart endpoint returns it (OpenAPI Cart). */
export interface Cart {
  cartId: string;
  status: 'ACTIVE' | 'CONVERTED' | 'MERGED' | 'EXPIRED';
  items: CartItem[];
  subtotal: string;
  /** Total quantity across all lines. */
  itemCount: number;
  /** Present only on the response that merged a guest cart in. */
  merge?: { merged: boolean; adjustedProductIds: string[] };
}

/** What the cart UI needs from the backend; tests pass a fake. */
export interface CartApi {
  get(): Promise<Cart>;
  add(productId: string, quantity: number): Promise<Cart>;
  setQuantity(itemId: string, quantity: number): Promise<Cart>;
  remove(itemId: string): Promise<Cart>;
}

/**
 * A failed cart call. Same shape as the account errors (status, code,
 * friendly message), plus `available` on INSUFFICIENT_INVENTORY.
 */
export class CartRequestError extends AuthRequestError {
  readonly available: number | undefined;

  constructor(status: number, code: string | undefined, message: string, available?: number) {
    super(status, code, message);
    this.name = 'CartRequestError';
    this.available = available;
  }
}

/**
 * The real calls. Credentials are read on every request, so signing in or out
 * takes effect on the next call without rebuilding the client.
 */
export function httpCartApi(creds: ShopperCredentials): CartApi {
  async function call(method: string, path: string, body?: unknown): Promise<Cart> {
    let res;
    try {
      res = await sendAsShopper(creds, method, `/cart${path}`, { body });
    } catch {
      throw new CartRequestError(0, undefined, "Couldn't reach the server. Check your connection and try again.");
    }
    if (!res.ok) throw toError(res.status, res.error, res.signedIn);

    const cart = res.body as Cart;
    // The guest cart is now part of the user's; its token is spent.
    if (cart.merge?.merged) creds.tokens.set(undefined);
    return cart;
  }

  return {
    get: () => call('GET', ''),
    add: (productId, quantity) => call('POST', '/items', { productId, quantity }),
    setQuantity: (itemId, quantity) => call('PATCH', `/items/${encodeURIComponent(itemId)}`, { quantity }),
    remove: (itemId) => call('DELETE', `/items/${encodeURIComponent(itemId)}`),
  };
}

function toError(status: number, error: ErrorBody | undefined, signedIn: boolean): CartRequestError {
  const code = error?.code;
  const available = typeof error?.details?.available === 'number' ? error.details.available : undefined;

  let message: string;
  switch (code) {
    case 'INSUFFICIENT_INVENTORY':
      message =
        available === undefined
          ? 'Not enough of this product in stock.'
          : available === 0
            ? 'Sorry, this product is out of stock.'
            : `Only ${available} left in stock.`;
      break;
    case 'PRODUCT_NOT_FOUND':
      message = 'This product is no longer available.';
      break;
    case 'FORBIDDEN':
      message = 'That item is no longer in your cart. Refresh to see your cart.';
      break;
    case 'UNAUTHORIZED':
      message = signedIn ? 'Your session has expired. Sign in again.' : 'Please sign in.';
      break;
    case 'RATE_LIMITED':
      message = 'Too many requests. Wait a moment and try again.';
      break;
    default:
      message =
        status >= 500
          ? 'The cart is having trouble right now. Try again shortly.'
          : (error?.message ?? `Request failed (HTTP ${status}).`);
  }
  return new CartRequestError(status, code, message, available);
}
