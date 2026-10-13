import type { Db } from '@ecommerce/shared';

import { unauthorized } from './errors.ts';
import type { Identity } from './identity.ts';

// The cart and inventory interfaces Checkout uses in-process (ICD §5.3–§5.4):
// CART-INT-01 (read the cart), CART-INT-02 (clear it), and PCAT-INT-02
// (decrement inventory). They run as SQL on the shared database so they can
// all take part in the single order-placement transaction (ICD §4.3); the
// Cart Service's HTTP /internal/carts endpoints can't join a transaction.

export type CartLookup =
  | { kind: 'active'; cartId: string }
  /** The cart has already been turned into an order (FR-3.9). */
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
 * CART-INT-01: finds the acting cart for `identity`. A registered user's cart
 * is their ACTIVE one (or else their most recent). A guest's is the one their
 * session token was issued for. Checkout never creates a cart, so an unknown
 * or expired guest token is 401.
 *
 * With `forUpdate`, the cart row is locked until the transaction ends, so two
 * confirmations of the same cart run one after the other (ICD §4.3).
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

/** CART-INT-01: the cart's lines, oldest first, with their price snapshots. */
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
 * PCAT-INT-02: takes each line's quantity out of stock. The product rows are
 * locked in a fixed order (by ID) so concurrent checkouts can't deadlock.
 * If any product is short, nothing is changed and the short product IDs are
 * returned; the caller then rolls back (FR-4.12, TC-CHK-012).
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
 * CART-INT-02, FR-3.10: empties the cart and marks it CONVERTED once the order
 * is placed, so the customer's next visit starts a new cart.
 */
export async function clearCart(tx: Db, cartId: string): Promise<void> {
  await tx.query('DELETE FROM cart_items WHERE cart_id = $1', [cartId]);
  await tx.query(`UPDATE carts SET status = 'CONVERTED', updated_at = now() WHERE id = $1`, [cartId]);
}
