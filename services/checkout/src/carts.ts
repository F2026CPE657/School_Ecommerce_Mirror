import type { Db } from '@ecommerce/shared';

import { unauthorized } from './errors.ts';
import type { Identity } from './identity.ts';

// Cart and inventory access for checkout (Checkout ICD v1.2 §5.3, §5.5).
// Bare § references in this file are to the Checkout/Order Service ICD v1.2
// (docs/icd/checkout-order-service.md); TC numbers are STP v1.1.
// Implements SRS v1.2 (docs/srs.md) FR-3.10, FR-3.11 (cart converted to the
// order and cleared) and FR-4.13 (inventory decrement); FR-3.9 only in part.
//
// - CART-INT-02 (clear the cart, §5.3) and the inventory decrement (§5.5) are,
//   as v1.2 specifies, direct cross-schema writes made inside the
//   order-placement transaction (§4.3), so they commit or roll back with the
//   order.
// - ICD v1.2 gap: CART-INT-01 should be an internal-route call to the Cart
//   Service (GET /internal/carts/current with X-Internal-Key and the
//   forwarded customer credential), which resolves the acting cart, merges a
//   guest cart into a user's cart, and re-checks availability (FR-3.9). The
//   Cart Service doesn't have that route yet, so findCart and getCartLines
//   read the cart tables directly.

export type CartLookup =
  | { kind: 'active'; cartId: string }
  /** The cart has already been turned into an order (FR-3.10). */
  | { kind: 'converted'; cartId: string }
  /** A registered user with no cart yet. */
  | { kind: 'none' };

/** A cart line as Checkout needs it. `unitPrice` is the cart's price snapshot. */
export interface CartLine {
  productId: string;
  name: string;
  quantity: number;
  unitPrice: string;
}

/**
 * Stand-in for CART-INT-01 (§4.1, §5.3): finds the acting cart for
 * `identity`. A registered user's cart is their ACTIVE one, or else their most
 * recent. A guest's is the cart their session token was issued for. §4.1: the
 * Checkout/Order Service never creates a cart, so an absent or unrecognized
 * guest token returns 401 UNAUTHORIZED.
 *
 * With `forUpdate`, the carts row is locked until the transaction ends (§4.3
 * step 3), so two confirmations of the same cart run one after the other.
 */
export async function findCart(db: Db, identity: Identity, { forUpdate = false } = {}): Promise<CartLookup> {
  const lock = forUpdate ? 'FOR UPDATE' : '';

  if (identity.kind === 'user') {
    const { rows } = await db.query(
      `SELECT id, status FROM carts
       WHERE user_id = $1
       ORDER BY (status = 'ACTIVE') DESC, updated_at DESC
       LIMIT 1 ${lock}`,
      [identity.userId],
    );
    const cart = rows[0] as { id: string; status: string } | undefined;
    if (cart?.status === 'ACTIVE') return { kind: 'active', cartId: cart.id };
    if (cart?.status === 'CONVERTED') return { kind: 'converted', cartId: cart.id };
    return { kind: 'none' };
  }

  const { rows } = await db.query(
    `SELECT id, status, (expires_at IS NOT NULL AND expires_at <= now()) AS expired
     FROM carts WHERE session_token_hash = $1 ${lock}`,
    [identity.sessionTokenHash],
  );
  const cart = rows[0] as { id: string; status: string; expired: boolean } | undefined;
  if (cart?.status === 'CONVERTED') return { kind: 'converted', cartId: cart.id };
  if (cart?.status === 'ACTIVE' && !cart.expired) return { kind: 'active', cartId: cart.id };
  throw unauthorized('Your cart session was not recognized.');
}

/** Stand-in for CART-INT-01: the cart's lines, oldest first, with their price snapshots. */
export async function getCartLines(db: Db, cartId: string): Promise<CartLine[]> {
  const { rows } = await db.query(
    `SELECT product_id AS "productId", name, quantity, unit_price_snapshot::text AS "unitPrice"
     FROM cart_items WHERE cart_id = $1
     ORDER BY created_at, id`,
    [cartId],
  );
  return rows as CartLine[];
}

/**
 * §5.5 inventory decrement (FR-4.13): takes each line's quantity out of
 * products.inventory_count inside the §4.3 transaction. §5.2: the products
 * rows are locked in ascending product_id order, after the carts row, so
 * every concurrent confirmation takes locks in the same order and none can
 * deadlock. No count can go below zero. If any product is short, nothing is
 * changed and the short product IDs are returned; the caller raises 409
 * INSUFFICIENT_INVENTORY and rolls back (TC-CART-015, TC-CHK-019; also the
 * concurrent case of TC-CHK-020, except that the losing order has not been
 * authorized yet, so there is nothing to void).
 * FR-3.9 (partial: availability is checked only here, at confirmation; v1.2
 * requires it before the cart proceeds to checkout, via CART-INT-01).
 */
export async function decrementInventory(tx: Db, lines: CartLine[]): Promise<string[]> {
  const wanted = new Map<string, number>();
  for (const line of lines) wanted.set(line.productId, (wanted.get(line.productId) ?? 0) + line.quantity);
  const ids = [...wanted.keys()];

  const { rows } = await tx.query(
    `SELECT id, inventory_count AS "inventoryCount" FROM products
     WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
    [ids],
  );
  const stock = new Map((rows as { id: string; inventoryCount: number }[]).map((r) => [r.id, r.inventoryCount]));
  const short = ids.filter((id) => (stock.get(id) ?? 0) < (wanted.get(id) ?? 0));
  if (short.length > 0) return short;

  await tx.query(
    `UPDATE products p
     SET inventory_count = p.inventory_count - w.qty, updated_at = now()
     FROM unnest($1::uuid[], $2::int[]) AS w(id, qty)
     WHERE p.id = w.id`,
    [ids, ids.map((id) => wanted.get(id))],
  );
  return [];
}

/**
 * CART-INT-02 (§5.3), FR-3.10, FR-3.11: converts the cart into the order
 * (status CONVERTED) and deletes its items, inside the §4.3 transaction. The
 * customer's next visit starts a new cart.
 */
export async function clearCart(tx: Db, cartId: string): Promise<void> {
  await tx.query('DELETE FROM cart_items WHERE cart_id = $1', [cartId]);
  await tx.query(`UPDATE carts SET status = 'CONVERTED', updated_at = now() WHERE id = $1`, [cartId]);
}
