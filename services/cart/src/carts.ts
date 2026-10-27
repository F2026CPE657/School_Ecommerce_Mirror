// Customer-facing cart routes (ICD CART-EXT-01..04) and cart lookup helpers.
// Implements SRS v1.2 FR-3.1–FR-3.6 (add, remove, adjust, live pricing,
// persistent user carts, guest session carts); docs/srs.md.
// FR-3.12 (merge a guest cart at login) is not implemented.

import { createHash, randomBytes } from 'node:crypto';

import { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError, bearerToken, verifyToken } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

import type { AuthConfig } from './auth.ts';
import type { ProductCatalog } from './catalog.ts';

export type CartStatus = 'ACTIVE' | 'CONVERTED' | 'EXPIRED';

/** A line item as clients see it (Cart ICD Table 6-2, CART-EXT-01). */
export interface CartItem {
  id: string;
  productId: string;
  name: string;
  quantity: number;
  /** Decimal string with two places, e.g. "4.99". */
  unitPriceSnapshot: string;
  /** quantity × unitPriceSnapshot, computed on read. */
  lineTotal: string;
}

/** GET /cart's response body (Cart ICD Table 6-1, CART-EXT-01). */
export interface CartResponse {
  cartId: string;
  status: CartStatus;
  items: CartItem[];
  subtotal: string;
  /** Total quantity across every line item. */
  itemCount: number;
}

/** Who the request is acting for (Cart ICD §4). */
export type Identity =
  | { kind: 'user'; userId: string }
  | { kind: 'guest'; sessionToken: string }
  /** No credentials at all: a guest's first-ever request. */
  | { kind: 'anonymous' };

export const SESSION_TOKEN_HEADER = 'X-Cart-Session-Token';
/** A guest cart expires this long after it was last used. */
export const GUEST_CART_TTL = '30 days';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The CartItem columns of cart_items, for SELECT and RETURNING lists. */
export const ITEM_COLUMNS = `id, product_id AS "productId", name, quantity,
  unit_price_snapshot::text AS "unitPriceSnapshot",
  (quantity * unit_price_snapshot)::text AS "lineTotal"`;

/**
 * Resolves the request's identity. A bearer token wins over a session token;
 * throws 401 if the bearer token is malformed, expired, or wrongly signed.
 * FR-3.5, FR-3.6: a cart belongs to the user's account or a guest's session
 * token.
 */
export function identify(req: Request, auth: AuthConfig): Identity {
  const token = bearerToken(req);
  if (token !== undefined) return { kind: 'user', userId: verifyToken(token, auth.jwtSecret) };
  const sessionToken = req.get(SESSION_TOKEN_HEADER);
  if (sessionToken) return { kind: 'guest', sessionToken };
  return { kind: 'anonymous' };
}

/**
 * The ACTIVE cart for `identity`, or null if it has none.
 * FR-3.5: a user's cart is found by account, so it persists across sessions
 * and devices.
 * FR-3.6: a guest's temporary cart is found by session token and expires
 * GUEST_CART_TTL after last use.
 */
export async function findCart(db: Db, identity: Identity): Promise<string | null> {
  if (identity.kind === 'user') {
    const { rows } = await db.query(
      `SELECT id FROM carts WHERE user_id = $1 AND status = 'ACTIVE'`,
      [identity.userId],
    );
    return (rows[0] as { id: string } | undefined)?.id ?? null;
  }
  if (identity.kind === 'guest') {
    const hash = hashSessionToken(identity.sessionToken);
    // Using a guest cart keeps it alive.
    const { rows } = await db.query(
      `UPDATE carts SET expires_at = now() + interval '${GUEST_CART_TTL}'
       WHERE session_token_hash = $1 AND status = 'ACTIVE' AND expires_at > now()
       RETURNING id`,
      [hash],
    );
    const id = (rows[0] as { id: string } | undefined)?.id;
    if (id) return id;
    // Unknown, converted, or expired; if expired, record that.
    await db.query(
      `UPDATE carts SET status = 'EXPIRED', updated_at = now()
       WHERE session_token_hash = $1 AND status = 'ACTIVE'`,
      [hash],
    );
  }
  return null;
}

/**
 * The ACTIVE cart for `identity`, created if it has none. A new guest cart
 * comes with a new session token, which is also set on `res`.
 * FR-3.5: create the user's account-linked cart.
 * FR-3.6: create a guest's temporary cart and issue its session token.
 */
export async function findOrCreateCart(db: Db, identity: Identity, res: Response): Promise<string> {
  const existing = await findCart(db, identity);
  if (existing) return existing;

  if (identity.kind === 'user') {
    // Another request may be creating the same user's cart right now; the
    // partial unique index lets only one win, and the loser reads the winner's.
    const { rows } = await db.query(
      `INSERT INTO carts (user_id) VALUES ($1)
       ON CONFLICT (user_id) WHERE status = 'ACTIVE' DO NOTHING
       RETURNING id`,
      [identity.userId],
    );
    const id = (rows[0] as { id: string } | undefined)?.id ?? (await findCart(db, identity));
    if (!id) throw new Error(`could not create a cart for user ${identity.userId}`);
    return id;
  }

  const sessionToken = randomBytes(32).toString('base64url');
  const { rows } = await db.query(
    `INSERT INTO carts (session_token_hash, expires_at)
     VALUES ($1, now() + interval '${GUEST_CART_TTL}')
     RETURNING id`,
    [hashSessionToken(sessionToken)],
  );
  res.set(SESSION_TOKEN_HEADER, sessionToken);
  return (rows[0] as { id: string }).id;
}

/** Only the hash is stored, so a database leak doesn't leak usable tokens. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A cart's line items, oldest first. FR-3.4: each with its line total. */
export async function getItems(db: Db, cartId: string): Promise<CartItem[]> {
  const { rows } = await db.query(
    `SELECT ${ITEM_COLUMNS} FROM cart_items WHERE cart_id = $1 ORDER BY created_at, id`,
    [cartId],
  );
  return rows as CartItem[];
}

/** Sum of the line totals, as a two-place decimal string. FR-3.4: cart total. */
export function subtotal(items: { lineTotal: string }[]): string {
  // Integer cents, so there's no floating-point rounding.
  const cents = items.reduce((sum, item) => sum + toCents(item.lineTotal), 0);
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

function toCents(price: string): number {
  const [whole = '0', fraction = '0'] = price.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2));
}

/** A line item's cart and product, or throws 404 if there's no such item. */
async function findItem(db: Db, itemId: string): Promise<{ cartId: string; productId: string }> {
  if (!UUID.test(itemId)) throw itemNotFound();
  const { rows } = await db.query(
    `SELECT cart_id AS "cartId", product_id AS "productId" FROM cart_items WHERE id = $1`,
    [itemId],
  );
  const item = rows[0] as { cartId: string; productId: string } | undefined;
  if (!item) throw itemNotFound();
  return item;
}

/**
 * The item, if it belongs to `identity`'s cart: 404 if it doesn't exist, 403
 * if it's someone else's. SRS §3.6.3: deny access to another user's cart.
 */
async function findOwnItem(db: Db, identity: Identity, itemId: string): Promise<{ productId: string }> {
  const item = await findItem(db, itemId);
  const cartId = await findCart(db, identity);
  if (item.cartId !== cartId) {
    throw new ApiError(403, 'FORBIDDEN', 'This item does not belong to your cart');
  }
  return item;
}

/** The /cart routes (ICD CART-EXT-01..04). */
export function createCartRouter(db: Db, catalog: ProductCatalog, auth: AuthConfig): Router {
  const router = Router();

  // Retrieve the current cart, creating an empty one if there's none
  // (CART-EXT-01).
  // FR-3.4: return line-item totals and the cart subtotal.
  // FR-3.5, FR-3.6: the user's persistent cart or the guest's session cart.
  router.get('/cart', async (req: Request, res: Response) => {
    const identity = identify(req, auth);
    const cartId = await findOrCreateCart(db, identity, res);
    const items = await getItems(db, cartId);
    const body: CartResponse = {
      cartId,
      status: 'ACTIVE',
      items,
      subtotal: subtotal(items),
      itemCount: items.reduce((n, item) => n + item.quantity, 0),
    };
    res.json(body);
  });

  // Add a product, or add to its quantity if it's already in the cart
  // (CART-EXT-02).
  // FR-3.1: add a product in a specified quantity.
  // FR-3.3: an increase is capped at available inventory.
  // FR-3.4: returns the line total (partial: not the new cart total; the
  // client re-reads GET /cart).
  router.post('/cart/items', async (req: Request, res: Response) => {
    const identity = identify(req, auth);
    const { productId, quantity } = parseAddItem(req.body);

    const product = await catalog.getProduct(productId);
    if (!product) throw new ApiError(404, 'PRODUCT_NOT_FOUND', 'No such product', { productId });
    if (quantity > product.inventoryCount) throw insufficientInventory(product.inventoryCount);

    const cartId = await findOrCreateCart(db, identity, res);
    // The guard on the update rejects an increment past the available stock.
    // The price snapshot is taken when the product is first added and kept.
    const { rows } = await db.query(
      `INSERT INTO cart_items (cart_id, product_id, name, unit_price_snapshot, quantity)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (cart_id, product_id) DO UPDATE
         SET quantity = cart_items.quantity + EXCLUDED.quantity, updated_at = now()
         WHERE cart_items.quantity + EXCLUDED.quantity <= $6
       RETURNING ${ITEM_COLUMNS}`,
      [cartId, product.id, product.name, product.price, quantity, product.inventoryCount],
    );
    const item = rows[0] as CartItem | undefined;
    if (!item) throw insufficientInventory(product.inventoryCount);
    res.status(201).json(item);
  });

  // Set an item's quantity (CART-EXT-03). Re-checks stock; keeps the price
  // snapshot.
  // FR-3.3: increase or decrease a product's quantity, subject to inventory.
  // FR-3.4: returns the line total (partial: not the new cart total).
  router.patch('/cart/items/:itemId', async (req: Request<{ itemId: string }>, res: Response) => {
    const identity = identify(req, auth);
    const quantity = parseQuantity(req.body);
    const { productId } = await findOwnItem(db, identity, req.params.itemId);

    // A product that's gone from the catalog has no stock to add from.
    const product = await catalog.getProduct(productId);
    const available = product?.inventoryCount ?? 0;
    if (quantity > available) throw insufficientInventory(available);

    const { rows } = await db.query(
      `UPDATE cart_items SET quantity = $2, updated_at = now() WHERE id = $1 RETURNING ${ITEM_COLUMNS}`,
      [req.params.itemId, quantity],
    );
    const item = rows[0] as CartItem | undefined;
    // Removed by a concurrent request since we looked it up.
    if (!item) throw itemNotFound();
    res.json(item);
  });

  // Remove an item whatever its quantity (CART-EXT-04).
  // FR-3.2: remove a product entirely from the cart.
  router.delete('/cart/items/:itemId', async (req: Request<{ itemId: string }>, res: Response) => {
    const identity = identify(req, auth);
    await findOwnItem(db, identity, req.params.itemId);
    await db.query('DELETE FROM cart_items WHERE id = $1', [req.params.itemId]);
    res.status(204).end();
  });

  return router;
}

/** Validates POST /cart/items' body (Cart ICD CART-EXT-02 request body). */
export function parseAddItem(body: unknown): { productId: string; quantity: number } {
  const productId = (body as { productId?: unknown } | undefined)?.productId;
  if (typeof productId !== 'string' || !UUID.test(productId)) {
    throw invalid('productId', 'productId must be a UUID');
  }
  return { productId, quantity: parseQuantity(body) };
}

/** Validates a body's `quantity` (Cart ICD CART-EXT-02, CART-EXT-03 request bodies). */
export function parseQuantity(body: unknown): number {
  const quantity = (body as { quantity?: unknown } | undefined)?.quantity;
  if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1) {
    throw invalid('quantity', 'quantity must be an integer of at least 1');
  }
  return quantity;
}

function invalid(field: string, message: string): ApiError {
  return new ApiError(400, 'VALIDATION_ERROR', message, { field });
}

function insufficientInventory(available: number): ApiError {
  return new ApiError(409, 'INSUFFICIENT_INVENTORY', 'Not enough of this product in stock', { available });
}

function itemNotFound(): ApiError {
  return new ApiError(404, 'ITEM_NOT_FOUND', 'No such cart item');
}
