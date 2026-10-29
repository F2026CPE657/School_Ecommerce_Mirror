// Customer-facing cart routes (ICD CART-EXT-01..04) and the cart read helpers
// they share with CART-INT-01. Implements SRS v1.2 FR-3.1–FR-3.6 (add,
// remove, adjust, live pricing, persistent user carts, guest session carts);
// docs/srs.md. Every route resolves the acting cart through identity.ts
// (Cart ICD v1.2 §4), after the guest-cart merge when one applies (FR-3.12,
// ICD §4.1; merge.ts).

import { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError, withTransaction } from '@ecommerce/shared';
import type { Db, TransactionalDb } from '@ecommerce/shared';

import type { AuthConfig } from './auth.ts';
import type { ProductCatalog } from './catalog.ts';
import { SESSION_TOKEN_HEADER, readCredentials, resolveCart } from './identity.ts';
import type { MergeResult, ResolvedCart } from './identity.ts';
import { applyMerge, prepareMerge, resolveCartWithMerge } from './merge.ts';

/** Cart ICD Table 6-3. MERGED is set by the guest-cart merge (FR-3.12, ICD §4.1). */
export type CartStatus = 'ACTIVE' | 'CONVERTED' | 'MERGED' | 'EXPIRED';

/** A line item as clients see it (Cart ICD Table 6-2). */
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

/** The Cart representation (Cart ICD Table 6-1) returned by CART-EXT-01..04. */
export interface CartResponse {
  cartId: string;
  status: CartStatus;
  items: CartItem[];
  subtotal: string;
  /** Total quantity across every line item. */
  itemCount: number;
  /** Only on the response to the request that merged a guest cart (ICD §4.1). */
  merge?: MergeResult;
}

/** Settings the cart routes need beyond credentials. */
export interface CartRouteOptions {
  /** GUEST_CART_TTL_SECONDS (FR-3.6). */
  guestCartTtlSeconds: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The CartItem columns of cart_items, for SELECT lists. */
const ITEM_COLUMNS = `id, product_id AS "productId", product_name_snapshot AS name, quantity,
  unit_price_snapshot::text AS "unitPriceSnapshot",
  (quantity * unit_price_snapshot)::text AS "lineTotal"`;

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

/** FR-3.4: the full Cart representation (Table 6-1), with subtotal and itemCount. */
export function cartResponse({ cartId, merge }: ResolvedCart, items: CartItem[]): CartResponse {
  return {
    cartId,
    // resolveCart only ever yields an ACTIVE cart.
    status: 'ACTIVE',
    items,
    subtotal: subtotal(items),
    itemCount: items.reduce((n, item) => n + item.quantity, 0),
    ...(merge ? { merge } : {}),
  };
}

/** FR-3.6: hands a newly created guest cart's token to the client (ICD §4). */
function sendIssuedToken(res: Response, { issuedSessionToken }: ResolvedCart): void {
  if (issuedSessionToken) res.set(SESSION_TOKEN_HEADER, issuedSessionToken);
}

/**
 * The product of item `itemId`, if the item is in cart `cartId`. A malformed,
 * nonexistent, or another cart's item id all get the same 403 FORBIDDEN (Cart
 * ICD Table 7-1, §9.2, §9.3). SRS §3.6.3: deny access to another user's cart.
 */
async function findItemInCart(db: Db, cartId: string, itemId: string): Promise<string> {
  if (!UUID.test(itemId)) throw itemForbidden();
  const { rows } = await db.query(`SELECT product_id AS "productId" FROM cart_items WHERE id = $1 AND cart_id = $2`, [
    itemId,
    cartId,
  ]);
  const item = rows[0] as { productId: string } | undefined;
  if (!item) throw itemForbidden();
  return item.productId;
}

/** The /cart routes (ICD CART-EXT-01..04). */
export function createCartRouter(
  db: TransactionalDb,
  catalog: ProductCatalog,
  auth: AuthConfig,
  { guestCartTtlSeconds }: CartRouteOptions,
): Router {
  const router = Router();
  const resolve = { create: true, guestCartTtlSeconds } as const;

  // Retrieve the current cart, creating an empty one if there's none
  // (CART-EXT-01).
  // FR-3.4: return line-item totals and the cart subtotal.
  // FR-3.5, FR-3.6: the user's persistent cart or the guest's session cart.
  // FR-3.12: with both credentials, merges the guest cart first (ICD §4.1).
  router.get('/cart', async (req: Request, res: Response) => {
    const creds = readCredentials(req, auth);
    const cart = await resolveCartWithMerge(db, catalog, creds, resolve);
    sendIssuedToken(res, cart);
    res.json(cartResponse(cart, await getItems(db, cart.cartId)));
  });

  // Add a product, or add to its quantity if it's already in the cart
  // (CART-EXT-02).
  // FR-3.1: add a product in a specified quantity, snapshotting its name and
  // price.
  // FR-3.3: an increase is capped at available inventory.
  // FR-3.4: returns the full updated cart (201).
  // FR-3.12: with both credentials, merges the guest cart first (ICD §4.1).
  router.post('/cart/items', async (req: Request, res: Response) => {
    const creds = readCredentials(req, auth);
    const { productId, quantity } = parseAddItem(req.body);

    // Validated before any write, so an unknown product, too little stock, or
    // an unreachable catalog changes nothing (ICD §8.1).
    const product = await catalog.getProduct(productId);
    if (!product) throw new ApiError('PRODUCT_NOT_FOUND', 'No such product', { productId });
    if (quantity > product.inventoryCount) throw insufficientInventory(product.inventoryCount);

    // FR-3.12: a guest-cart merge's inventory is fetched up front too; the
    // merge itself runs first inside the add's transaction, so the add sees
    // the merged quantities and a rejected add leaves the merge undone (ICD
    // §4.1).
    const pendingMerge = await prepareMerge(db, catalog, creds);

    // Creating the cart and writing its line commit together, so a rejected
    // add leaves no new cart behind and issues no token (SRS §3.6.1).
    const { cart, items } = await withTransaction(db, async (tx) => {
      const merge = pendingMerge && (await applyMerge(tx, catalog, pendingMerge));
      const resolved = await resolveCart(tx, creds, resolve);
      const cart: ResolvedCart = merge ? { ...resolved, merge } : resolved;
      // The guard on the update rejects an increment past the available stock.
      // The name and price snapshots are taken when the product is first added
      // and kept.
      const { rows } = await tx.query(
        `INSERT INTO cart_items (cart_id, product_id, product_name_snapshot, unit_price_snapshot, quantity)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (cart_id, product_id) DO UPDATE
           SET quantity = cart_items.quantity + EXCLUDED.quantity, updated_at = now()
           WHERE cart_items.quantity + EXCLUDED.quantity <= $6
         RETURNING id`,
        [cart.cartId, product.id, product.name, product.price, quantity, product.inventoryCount],
      );
      if (!rows[0]) throw insufficientInventory(product.inventoryCount);
      return { cart, items: await getItems(tx, cart.cartId) };
    });
    sendIssuedToken(res, cart);
    res.status(201).json(cartResponse(cart, items));
  });

  // Set an item's quantity (CART-EXT-03). Re-checks stock; keeps the price
  // snapshot.
  // FR-3.3: increase or decrease a product's quantity, subject to inventory.
  // FR-3.4: returns the full updated cart (200).
  // FR-3.12: with both credentials, merges the guest cart first (ICD §4.1).
  router.patch('/cart/items/:itemId', async (req: Request<{ itemId: string }>, res: Response) => {
    const creds = readCredentials(req, auth);
    const quantity = parseQuantity(req.body);
    const cart = await resolveCartWithMerge(db, catalog, creds, resolve);
    sendIssuedToken(res, cart);
    const productId = await findItemInCart(db, cart.cartId, req.params.itemId);

    const product = await catalog.getProduct(productId);
    if (!product) throw new ApiError('PRODUCT_NOT_FOUND', 'This product is no longer in the catalog', { productId });
    if (quantity > product.inventoryCount) throw insufficientInventory(product.inventoryCount);

    const { rows } = await db.query(
      `UPDATE cart_items SET quantity = $3, updated_at = now() WHERE id = $1 AND cart_id = $2 RETURNING id`,
      [req.params.itemId, cart.cartId, quantity],
    );
    // Removed by a concurrent request since we looked it up.
    if (!rows[0]) throw itemForbidden();
    res.json(cartResponse(cart, await getItems(db, cart.cartId)));
  });

  // Remove an item whatever its quantity (CART-EXT-04).
  // FR-3.2: remove a product entirely from the cart.
  // FR-3.4: returns the full updated cart (200).
  // FR-3.12: with both credentials, merges the guest cart first (ICD §4.1).
  router.delete('/cart/items/:itemId', async (req: Request<{ itemId: string }>, res: Response) => {
    const creds = readCredentials(req, auth);
    const cart = await resolveCartWithMerge(db, catalog, creds, resolve);
    sendIssuedToken(res, cart);
    const { itemId } = req.params;
    if (!UUID.test(itemId)) throw itemForbidden();

    const { rows } = await db.query('DELETE FROM cart_items WHERE id = $1 AND cart_id = $2 RETURNING id', [
      itemId,
      cart.cartId,
    ]);
    if (!rows[0]) throw itemForbidden();
    res.json(cartResponse(cart, await getItems(db, cart.cartId)));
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
  return new ApiError('VALIDATION_ERROR', message, { field });
}

function insufficientInventory(available: number): ApiError {
  return new ApiError('INSUFFICIENT_INVENTORY', 'Not enough of this product in stock', { available });
}

/** Cart ICD Table 7-1: the same 403 whether the item is malformed, missing, or not yours. */
function itemForbidden(): ApiError {
  return new ApiError('FORBIDDEN', 'This item does not belong to your cart');
}
