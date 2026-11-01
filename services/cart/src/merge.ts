// Guest-cart merge at login (Cart ICD v1.2 §4.1, Table 6-1 `merge`).
// Implements SRS v1.2 FR-3.12 (docs/srs.md): when a request carries both a
// valid access token and the X-Cart-Session-Token of an ACTIVE, unexpired
// guest cart, the guest cart's lines are copied into the user's cart, capped
// at current inventory, and the guest cart becomes MERGED. Runs before the
// triggering request is handled, on every CART-EXT route and CART-INT-01.

import { withTransaction } from '@ecommerce/shared';
import type { Db, TransactionalDb } from '@ecommerce/shared';

import type { CatalogProduct, ProductCatalog } from './catalog.ts';
import { createUserCart, hashSessionToken, resolveCart } from './identity.ts';
import type { Credentials, MergeResult, ResolveOptions, ResolvedCart } from './identity.ts';

interface GuestLine {
  productId: string;
  quantity: number;
  name: string;
  unitPriceSnapshot: string;
}

/**
 * FR-3.12 / ICD §4.1: merges the guest cart named by `creds.sessionToken`
 * into user `creds.userId`'s ACTIVE cart (created if they have none) and
 * returns the merge object for the response; null when no merge applies
 * (either credential absent, or the token resolves no ACTIVE, unexpired guest
 * cart — such a token is just ignored).
 *
 * Every guest product's current inventoryCount is fetched through
 * PCAT-INT-01 before anything is written (prepareMerge), so an unreachable Product Search
 * Service fails the request with 502 DEPENDENCY_UNAVAILABLE and leaves both
 * carts unchanged (ICD §4.1 Failure, §8). The writes then run in one
 * transaction (applyMerge) that locks both carts rows (SELECT … FOR UPDATE, in id order so
 * two merges can't deadlock) and re-checks that the guest cart is still
 * ACTIVE, so two concurrent requests with the same token merge it once.
 */
export async function mergeGuestCart(
  db: TransactionalDb,
  catalog: ProductCatalog,
  creds: Credentials,
): Promise<MergeResult | null> {
  const pending = await prepareMerge(db, catalog, creds);
  if (!pending) return null;
  return withTransaction(db, (tx) => applyMerge(tx, catalog, pending));
}

/** A merge that applies, with the guest products' inventory already fetched. */
export interface PendingMerge {
  userId: string;
  guestCartId: string;
  inventory: Map<string, CatalogProduct | null>;
}

/**
 * The read-only first half of the merge: finds the guest cart (null if no
 * merge applies) and fetches its products' inventory through PCAT-INT-01,
 * outside any transaction. A PCAT-INT-01 failure throws here (502), before
 * any write (NFR §3.6.1).
 */
export async function prepareMerge(db: Db, catalog: ProductCatalog, creds: Credentials): Promise<PendingMerge | null> {
  const { userId, sessionToken } = creds;
  if (userId === undefined || sessionToken === undefined) return null;

  const guestCartId = await findMergeableGuestCart(db, sessionToken);
  if (!guestCartId) return null;

  const inventory = await fetchInventory(catalog, await guestProductIds(db, guestCartId));
  return { userId, guestCartId, inventory };
}

/**
 * The write half of the merge, run inside the caller's transaction `tx`:
 * returns the merge object, or null if a concurrent request merged (or
 * otherwise closed) the guest cart first.
 */
export async function applyMerge(
  tx: Db,
  catalog: ProductCatalog,
  { userId, guestCartId, inventory }: PendingMerge,
): Promise<MergeResult | null> {
  const userCartId = await createUserCart(tx, userId);

  // Lock both carts in a consistent (id) order.
  const { rows: locked } = await tx.query(
    `SELECT id, status, expires_at > now() AS live FROM carts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
    [[guestCartId, userCartId]],
  );
  const guest = (locked as { id: string; status: string; live: boolean }[]).find((c) => c.id === guestCartId);
  // Merged (or converted, or lapsed) by a concurrent request since we looked.
  if (!guest || guest.status !== 'ACTIVE' || !guest.live) return null;

  // The guest's lines as of the lock; one added after the inventory fetch
  // is looked up now (a PCAT-INT-01 failure rolls everything back).
  const lines = await guestLines(tx, guestCartId);
  const missing = lines.map((l) => l.productId).filter((id) => !inventory.has(id));
  for (const [id, product] of await fetchInventory(catalog, missing)) inventory.set(id, product);

  const adjustedProductIds: string[] = [];
  for (const line of lines) {
    // A product PCAT-INT-01 no longer finds counts as zero inventory.
    const available = Math.max(0, inventory.get(line.productId)?.inventoryCount ?? 0);
    const { rows } = await tx.query(`SELECT id, quantity FROM cart_items WHERE cart_id = $1 AND product_id = $2`, [
      userCartId,
      line.productId,
    ]);
    const target = rows[0] as { id: string; quantity: number } | undefined;
    // Product in both carts: quantities added, the sum capped at inventory;
    // the target line keeps its own snapshots. Product only in the guest
    // cart: its quantity capped, inserted with the guest's snapshots.
    const wanted = (target?.quantity ?? 0) + line.quantity;
    const quantity = Math.min(wanted, available);
    if (quantity < wanted) adjustedProductIds.push(line.productId);

    if (target && quantity === target.quantity) continue;
    if (target && quantity > 0) {
      await tx.query(`UPDATE cart_items SET quantity = $2, updated_at = now() WHERE id = $1`, [target.id, quantity]);
    } else if (target) {
      // Capped to zero (out of stock or gone): the line can't stay.
      await tx.query(`DELETE FROM cart_items WHERE id = $1`, [target.id]);
    } else if (quantity > 0) {
      await tx.query(
        `INSERT INTO cart_items (cart_id, product_id, product_name_snapshot, unit_price_snapshot, quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [userCartId, line.productId, line.name, line.unitPriceSnapshot, quantity],
      );
    }
    // else: a guest-only line capped to 0 or gone is not carried over.
  }

  // Close the guest cart so its token no longer resolves and a replay can't
  // merge it twice.
  await tx.query(`UPDATE carts SET status = 'MERGED', updated_at = now() WHERE id = $1`, [guestCartId]);
  await tx.query(`DELETE FROM cart_items WHERE cart_id = $1`, [guestCartId]);
  await tx.query(`UPDATE carts SET updated_at = now() WHERE id = $1`, [userCartId]);
  return { merged: true, adjustedProductIds };
}

/**
 * The ACTIVE, unexpired guest cart for `sessionToken`, if any. A lapsed one
 * is marked EXPIRED, as when a guest presents it alone (FR-3.6).
 */
async function findMergeableGuestCart(db: Db, sessionToken: string): Promise<string | null> {
  const hash = hashSessionToken(sessionToken);
  const { rows } = await db.query(
    `SELECT id, expires_at > now() AS live FROM carts
     WHERE session_token_hash = $1 AND user_id IS NULL AND status = 'ACTIVE'`,
    [hash],
  );
  const cart = rows[0] as { id: string; live: boolean } | undefined;
  if (!cart) return null;
  if (cart.live) return cart.id;
  await db.query(`UPDATE carts SET status = 'EXPIRED', updated_at = now() WHERE id = $1 AND status = 'ACTIVE'`, [
    cart.id,
  ]);
  return null;
}

async function guestProductIds(db: Db, cartId: string): Promise<string[]> {
  const { rows } = await db.query(`SELECT product_id AS "productId" FROM cart_items WHERE cart_id = $1`, [cartId]);
  return (rows as { productId: string }[]).map((r) => r.productId);
}

/** The guest cart's lines, oldest first (the order adjustedProductIds follows). */
async function guestLines(db: Db, cartId: string): Promise<GuestLine[]> {
  const { rows } = await db.query(
    `SELECT product_id AS "productId", quantity, product_name_snapshot AS name,
       unit_price_snapshot::text AS "unitPriceSnapshot"
     FROM cart_items WHERE cart_id = $1 ORDER BY created_at, id`,
    [cartId],
  );
  return rows as GuestLine[];
}

/** PCAT-INT-01 for each product; null for one that's gone. Throws 502 if the catalog is down. */
async function fetchInventory(catalog: ProductCatalog, productIds: string[]): Promise<Map<string, CatalogProduct | null>> {
  const products = await Promise.all(productIds.map((id) => catalog.getProduct(id)));
  return new Map(productIds.map((id, i) => [id, products[i] ?? null]));
}

/**
 * Resolves the acting cart (ICD §4) after running the guest-cart merge when
 * it applies (§4.1), so the request is handled against the merged cart and
 * its response can carry the `merge` object.
 */
export async function resolveCartWithMerge(
  db: TransactionalDb,
  catalog: ProductCatalog,
  creds: Credentials,
  options: ResolveOptions & { create: true },
): Promise<ResolvedCart>;
export async function resolveCartWithMerge(
  db: TransactionalDb,
  catalog: ProductCatalog,
  creds: Credentials,
  options: ResolveOptions,
): Promise<ResolvedCart | null>;
export async function resolveCartWithMerge(
  db: TransactionalDb,
  catalog: ProductCatalog,
  creds: Credentials,
  options: ResolveOptions,
): Promise<ResolvedCart | null> {
  const merge = await mergeGuestCart(db, catalog, creds);
  const cart = await resolveCart(db, creds, options);
  return cart && merge ? { ...cart, merge } : cart;
}
