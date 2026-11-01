import type { Db } from '@ecommerce/shared';
import { internalHeaders } from '@ecommerce/shared';

import { cartAlreadyConverted, cartEmpty, dependencyUnavailable, insufficientInventory, unauthorized } from './errors.ts';
import type { Identity } from './identity.ts';

// Cart and inventory access for checkout (Checkout ICD v1.2 §5.3, §5.5).
// Bare § references in this file are to the Checkout/Order Service ICD v1.2
// (docs/icd/checkout-order-service.md); TC numbers are STP v1.1.
// Implements SRS v1.2 (docs/srs.md) FR-3.9 (availability re-checked before
// checkout, by the Cart Service through CART-INT-01), FR-3.10, FR-3.11 (cart
// converted to the order and cleared), FR-4.13 (inventory decrement) and
// FR-4.17 (inventory restored on cancellation).
//
// - CART-INT-01 (§5.3) is the Cart Service's internal route
//   GET /internal/carts/current, called by httpCartReader with X-Internal-Key
//   and the forwarded customer credential(s). Every read of the acting cart
//   (CHK-EXT-01, -04, -05) goes through it, outside any database
//   transaction. The Cart Service resolves the acting cart (merging a guest
//   cart into the user's cart when both credentials are sent), never creates
//   one, and re-checks every line's availability (FR-3.9).
// - CART-INT-02 (clear the cart, §5.3) and the inventory decrement and
//   restore (§5.5) are, as v1.2 specifies, direct cross-schema writes made
//   inside Checkout's own transactions (§4.3, §5.9), so they commit or roll
//   back with the order or the status change.
// - §5.2: every statement here reaches another service's schema, so it is
//   schema-qualified (cart.carts, cart.cart_items, search.products); the
//   connection's search_path is the checkout schema.

/** A cart line as Checkout needs it. `unitPrice` is the cart's price snapshot. */
export interface CartLine {
  productId: string;
  name: string;
  quantity: number;
  unitPrice: string;
}

/** The acting cart (§5.3 Response Fields Consumed: cartId and its lines). */
export interface ActingCart {
  cartId: string;
  lines: CartLine[];
}

/** CART-INT-01 (§5.3), as the checkout routes use it. */
export interface CartReader {
  /**
   * The caller's ACTIVE cart with at least one line, availability re-checked
   * by the Cart Service. §5.3 Failure Handling: no ACTIVE cart is 401
   * UNAUTHORIZED for a guest token and 409 CART_EMPTY for a registered user;
   * an ACTIVE cart with no items is 409 CART_EMPTY; a short line is 409
   * INSUFFICIENT_INVENTORY with the Cart Service's details.productIds; an
   * unreachable Cart Service or any other answer is 502
   * DEPENDENCY_UNAVAILABLE. §4.1: the Checkout/Order Service never creates a
   * cart.
   */
  readActingCart(identity: Identity): Promise<ActingCart>;
}

/** How long to wait for the Cart Service (which itself calls Product Search, PCAT-INT-01). */
export const CART_READER_TIMEOUT_MS = 5_000;

/**
 * CART-INT-01 over HTTP (§5.3; Cart Service ICD §5.4): GET
 * {cartUrl}/internal/carts/current with the X-Internal-Key header
 * (`internalApiKey`, INTERNAL_API_KEY) and the customer's credential
 * forwarded -- the bearer access token, the guest's X-Cart-Session-Token, or
 * both (§4.1, §9.5; SDD §4.5.2). Any `merge` object in the answer is
 * ignored: a merged cart simply has different contents, which makes an
 * earlier summary stale (§4.2).
 */
export function httpCartReader(cartUrl: string, internalApiKey: string, fetchFn: typeof fetch = fetch): CartReader {
  return {
    async readActingCart(identity) {
      const forwarded =
        identity.kind === 'user'
          ? { accessToken: identity.accessToken, cartSessionToken: identity.cartSessionToken }
          : { cartSessionToken: identity.sessionToken };

      let res: Response;
      try {
        res = await fetchFn(`${cartUrl}/internal/carts/current`, {
          headers: internalHeaders(internalApiKey, forwarded),
          signal: AbortSignal.timeout(CART_READER_TIMEOUT_MS),
        });
      } catch (err) {
        console.error('cart service unreachable:', (err as Error).message);
        throw dependencyUnavailable();
      }

      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (res.status === 200) {
        const cart = parseCart(body);
        if (!cart) {
          console.error('cart service answered CART-INT-01 with an unexpected body');
          throw dependencyUnavailable();
        }
        if (cart.lines.length === 0) throw cartEmpty();
        return cart;
      }
      const error = body?.error as { code?: unknown; details?: { productIds?: unknown } } | undefined;
      // 404 CART_NOT_FOUND: no ACTIVE cart behind the credential.
      if (res.status === 404 && error?.code === 'CART_NOT_FOUND') {
        if (identity.kind === 'guest') throw unauthorized('Your cart session was not recognized.');
        throw cartEmpty();
      }
      // 409 INSUFFICIENT_INVENTORY (FR-3.9; TC-CART-015): passed through with
      // the same details.productIds, before any payment is authorized.
      const productIds = error?.details?.productIds;
      if (
        res.status === 409 &&
        error?.code === 'INSUFFICIENT_INVENTORY' &&
        Array.isArray(productIds) &&
        productIds.every((id) => typeof id === 'string')
      ) {
        throw insufficientInventory(productIds as string[]);
      }
      // 401: the forwarded access token was rejected (SDD §5.4). A wrong
      // internal key is a deployment fault, which this cannot tell apart.
      if (res.status === 401) throw unauthorized('Access token is invalid or expired.');
      console.error(`cart service answered HTTP ${res.status} to CART-INT-01`);
      throw dependencyUnavailable();
    },
  };
}

/** The CART-INT-01 200 body (cartId, status, items[], subtotal), or null if it isn't one. */
function parseCart(body: Record<string, unknown> | null): ActingCart | null {
  if (!body || typeof body.cartId !== 'string' || body.status !== 'ACTIVE' || !Array.isArray(body.items)) return null;
  const lines: CartLine[] = [];
  for (const item of body.items as Record<string, unknown>[]) {
    if (
      typeof item !== 'object' ||
      item === null ||
      typeof item.productId !== 'string' ||
      typeof item.name !== 'string' ||
      !Number.isInteger(item.quantity) ||
      (item.quantity as number) < 1 ||
      typeof item.unitPriceSnapshot !== 'string' ||
      !/^\d+\.\d{2}$/.test(item.unitPriceSnapshot)
    ) {
      return null;
    }
    lines.push({
      productId: item.productId,
      name: item.name,
      quantity: item.quantity as number,
      unitPrice: item.unitPriceSnapshot,
    });
  }
  return { cartId: body.cartId, lines };
}

/**
 * The cart's lines, oldest first, with their name and price snapshots, read
 * directly inside the §4.3 transaction after the carts row is locked, to
 * confirm the cart is unchanged since CART-INT-01 returned it.
 */
export async function getCartLines(db: Db, cartId: string): Promise<CartLine[]> {
  const { rows } = await db.query(
    `SELECT product_id AS "productId", product_name_snapshot AS name, quantity,
       unit_price_snapshot::text AS "unitPrice"
     FROM cart.cart_items WHERE cart_id = $1
     ORDER BY created_at, id`,
    [cartId],
  );
  return rows as CartLine[];
}

/**
 * §4.3 step 3, §5.3: locks the originating carts row (SELECT ... FOR UPDATE)
 * for the rest of the transaction, so two confirmations of the same cart run
 * one after the other, and returns its status ('ACTIVE', 'CONVERTED', ...),
 * or null if it no longer exists.
 */
export async function lockCart(tx: Db, cartId: string): Promise<string | null> {
  const { rows } = await tx.query('SELECT status FROM cart.carts WHERE id = $1 FOR UPDATE', [cartId]);
  return (rows[0] as { status: string } | undefined)?.status ?? null;
}

/** Each product's total quantity, in ascending productId order (§5.2 lock order). */
function quantitiesByProduct(lines: { productId: string; quantity: number }[]): { ids: string[]; qty: number[] } {
  const wanted = new Map<string, number>();
  for (const line of lines) wanted.set(line.productId, (wanted.get(line.productId) ?? 0) + line.quantity);
  const ids = [...wanted.keys()].sort();
  return { ids, qty: ids.map((id) => wanted.get(id) as number) };
}

/**
 * §5.5 inventory decrement (FR-4.13): takes each line's quantity out of
 * products.inventory_count inside the §4.3 transaction. §5.2: the products
 * rows are locked in ascending product_id order, after the carts row, so
 * every concurrent confirmation takes locks in the same order and none can
 * deadlock. No count can go below zero. If any product is short (stock
 * taken by a concurrent order after CART-INT-01's re-check), nothing is
 * changed and the short product IDs are returned; the caller raises 409
 * INSUFFICIENT_INVENTORY, rolls back, and voids (TC-CHK-019, TC-CHK-020).
 */
export async function decrementInventory(tx: Db, lines: CartLine[]): Promise<string[]> {
  const { ids, qty } = quantitiesByProduct(lines);
  const { rows } = await tx.query(
    `SELECT id, inventory_count AS "inventoryCount" FROM search.products
     WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
    [ids],
  );
  const stock = new Map((rows as { id: string; inventoryCount: number }[]).map((r) => [r.id, r.inventoryCount]));
  const short = ids.filter((id, i) => (stock.get(id) ?? 0) < (qty[i] as number));
  if (short.length > 0) return short;

  await tx.query(
    `UPDATE search.products p
     SET inventory_count = p.inventory_count - w.qty, updated_at = now()
     FROM unnest($1::uuid[], $2::int[]) AS w(id, qty)
     WHERE p.id = w.id`,
    [ids, qty],
  );
  return [];
}

/**
 * §5.5 inventory restore (FR-4.17): on cancellation (CHK-INT-01), inside the
 * transaction that records CANCELLED, adds each order line's quantity back,
 * locking the products rows in ascending product_id order (§5.2) as the
 * decrement does. A product no longer in the catalog is skipped.
 */
export async function restoreInventory(tx: Db, lines: { productId: string; quantity: number }[]): Promise<void> {
  const { ids, qty } = quantitiesByProduct(lines);
  if (ids.length === 0) return;
  await tx.query('SELECT id FROM search.products WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids]);
  await tx.query(
    `UPDATE search.products p
     SET inventory_count = p.inventory_count + w.qty, updated_at = now()
     FROM unnest($1::uuid[], $2::int[]) AS w(id, qty)
     WHERE p.id = w.id`,
    [ids, qty],
  );
}

/**
 * CART-INT-02 (§5.3), FR-3.10, FR-3.11: converts the cart into the order and
 * deletes its items, inside the §4.3 transaction. The conversion is guarded
 * (`AND status = 'ACTIVE'`): if no row is updated the cart was already
 * converted, so 409 CART_ALREADY_CONVERTED is thrown and the caller rolls
 * back. The customer's next visit starts a new cart.
 */
export async function clearCart(tx: Db, cartId: string): Promise<void> {
  const { rows } = await tx.query(
    `UPDATE cart.carts SET status = 'CONVERTED', updated_at = now()
     WHERE id = $1 AND status = 'ACTIVE' RETURNING id`,
    [cartId],
  );
  if (rows.length === 0) throw cartAlreadyConverted();
  await tx.query('DELETE FROM cart.cart_items WHERE cart_id = $1', [cartId]);
}
