import type { Db } from '@ecommerce/shared';

import type { Totals } from './money.ts';
import type { StoredPaymentMethod } from './sessions.ts';
import type { Address } from './validation.ts';

// Persistence for orders, order items, status history, and payments
// (Checkout ICD v1.2 §5.2; Tables 6-2 to 6-6).
// "ICD" and bare § and Table references here are to the Checkout/Order
// Service ICD v1.2 (docs/icd/checkout-order-service.md).
// Implements SRS v1.2 (docs/srs.md) FR-1.19 to FR-1.21 (order history),
// FR-4.10, FR-4.11 (persistent order record), FR-4.14 (status tracking and
// transitions), FR-4.15 (status lookup), FR-4.17 (cancellation), and the
// §3.4 order entities.
// The tables are in the "checkout" schema (§5.2; migrations in
// services/checkout/migrations), reached unqualified through the
// connection's search_path. The shipping address is snapshotted into
// order_shipping_addresses, referenced by orders.shipping_address_id.

export type OrderStatus = 'PLACED' | 'PROCESSING' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED';
export const ORDER_STATUSES: readonly OrderStatus[] = ['PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'];

/**
 * Table 6-6 (FR-4.14, FR-4.17): the statuses each status may move to.
 * DELIVERED and CANCELLED are terminal; nothing moves back to PLACED.
 */
export const PERMITTED_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  PLACED: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['SHIPPED', 'CANCELLED'],
  SHIPPED: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

/** Table 6-6: whether `from` may move to `to`. */
export function isPermittedTransition(from: OrderStatus, to: OrderStatus): boolean {
  return PERMITTED_TRANSITIONS[from].includes(to);
}

/** Table 6-2 items[]: productId, name, quantity, unitPrice, lineTotal. */
export interface LineItem {
  productId: string;
  name: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
}

/**
 * Table 6-2 payment: method, brand, last4 (null when the method has none,
 * e.g. a digital wallet; Table 6-5), and status (AUTHORIZED or VOIDED; no
 * capture in this release).
 */
export interface PaymentDisplay {
  method: string;
  brand: string | null;
  last4: string | null;
  status: 'AUTHORIZED' | 'VOIDED';
}

/** Table 6-2 (Order Representation): the fields CHK-EXT-05 and CHK-EXT-07 share. */
export interface OrderBase extends Totals {
  orderId: string;
  status: OrderStatus;
  createdAt: string;
  items: LineItem[];
  shippingAddress: Address;
  payment: PaymentDisplay;
}

/** Table 6-2 as returned by CHK-EXT-07, adding statusHistory. */
export interface OrderDetail extends OrderBase {
  statusHistory: { status: OrderStatus; changedAt: string }[];
}

/** The Table 6-2 summary subset returned by CHK-EXT-06. */
export interface OrderListItem {
  orderId: string;
  status: OrderStatus;
  total: string;
  currency: string;
  itemCount: number;
  createdAt: string;
}

/**
 * §4.3 step 3, FR-4.10, FR-4.11: inserts the order (status PLACED, Table 6-3)
 * with its address snapshot (order_shipping_addresses, §5.2), its order items
 * (Table 6-4), and its first status-history entry. Each item's name and unit price are copied from the
 * cart line and are immutable afterwards (SRS §3.4, TC-DB-004). Returns the
 * order's creation time.
 * FR-1.19: a registered user's order keeps their user_id, so it joins their
 * order history (null for a guest order).
 */
export async function insertOrder(
  tx: Db,
  order: {
    orderId: string;
    userId: string | null;
    /** NOT NULL in Table 6-3: the token's email claim or the guest's contact email. */
    contactEmail: string;
    totals: Totals;
    shippingAddress: Address;
    /** The saved address the snapshot was copied from (FR-4.4), if any; information only. */
    sourceAddressId?: string | null;
    items: LineItem[];
  },
): Promise<Date> {
  const { totals: t, shippingAddress: a } = order;
  // §5.2: the immutable address snapshot, which the order references.
  // source_address_id records the saved address it was copied from (logical
  // reference, information only), or NULL for an address entered at checkout.
  const { rows: address } = await tx.query(
    `INSERT INTO order_shipping_addresses (line1, line2, city, region, postal_code, country, source_address_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [a.line1, a.line2, a.city, a.region, a.postalCode, a.country, order.sourceAddressId ?? null],
  );
  const { rows } = await tx.query(
    `INSERT INTO orders
       (id, user_id, shipping_address_id, contact_email, status, subtotal, tax, shipping_fee, total, currency)
     VALUES ($1, $2, $3, $4, 'PLACED', $5, $6, $7, $8, $9)
     RETURNING created_at AS "createdAt"`,
    [
      order.orderId, order.userId, (address[0] as { id: string }).id, order.contactEmail,
      t.subtotal, t.tax, t.shippingFee, t.total, t.currency,
    ],
  );
  const createdAt = (rows[0] as { createdAt: Date }).createdAt;

  await tx.query(
    `INSERT INTO order_items (order_id, position, product_id, product_name, quantity, unit_price, line_total)
     SELECT $1, i.position, i.product_id, i.product_name, i.quantity, i.unit_price, i.line_total
     FROM unnest($2::int[], $3::uuid[], $4::text[], $5::int[], $6::numeric[], $7::numeric[])
       AS i(position, product_id, product_name, quantity, unit_price, line_total)`,
    [
      order.orderId,
      order.items.map((_, index) => index),
      order.items.map((i) => i.productId),
      order.items.map((i) => i.name),
      order.items.map((i) => i.quantity),
      order.items.map((i) => i.unitPrice),
      order.items.map((i) => i.lineTotal),
    ],
  );

  // FR-4.14: the status history (backing CHK-EXT-07 statusHistory) starts at
  // PLACED; CHK-INT-01 appends every later transition (recordStatusChange).
  await tx.query(
    `INSERT INTO order_status_history (order_id, from_status, to_status, changed_at) VALUES ($1, NULL, 'PLACED', $2)`,
    [
      order.orderId,
      createdAt,
    ],
  );
  return createdAt;
}

/**
 * §4.3 step 3, Table 6-5: inserts the Payment row with status AUTHORIZED.
 * card_brand and card_last4 are the only card data stored: no card number,
 * CVV, expiry date, or payment token (§9.2, SRS §3.6.3, TC-SEC-004).
 */
export async function insertPayment(
  tx: Db,
  payment: { orderId: string; gatewayReference: string; method: StoredPaymentMethod; amount: string },
): Promise<void> {
  const m = payment.method;
  await tx.query(
    `INSERT INTO payments (order_id, gateway_reference, method, card_brand, card_last4, status, amount)
     VALUES ($1, $2, $3, $4, $5, 'AUTHORIZED', $6)`,
    [payment.orderId, payment.gatewayReference, m.method, m.brand, m.last4, payment.amount],
  );
}

/** What CHK-INT-01 needs to know about an order before changing its status. */
export interface OrderForTransition {
  orderId: string;
  status: OrderStatus;
  contactEmail: string;
  total: string;
  currency: string;
  /** The AUTHORIZED payment's gateway reference, or null if none is AUTHORIZED. */
  gatewayReference: string | null;
}

/**
 * CHK-INT-01 (§5.9): the order `orderId` with its contact email, totals, and
 * AUTHORIZED payment's gateway reference, or null if there is no such order.
 * With `forUpdate` the orders row is locked (SELECT ... FOR UPDATE) for the
 * rest of the transaction.
 */
export async function loadOrderForTransition(
  db: Db,
  orderId: string,
  { forUpdate = false }: { forUpdate?: boolean } = {},
): Promise<OrderForTransition | null> {
  const { rows } = await db.query(
    `SELECT id AS "orderId", status, contact_email AS "contactEmail", total::text AS total, currency
     FROM orders WHERE id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [orderId],
  );
  const order = rows[0] as Omit<OrderForTransition, 'gatewayReference'> | undefined;
  if (!order) return null;
  const { rows: payments } = await db.query(
    `SELECT gateway_reference AS "gatewayReference" FROM payments
     WHERE order_id = $1 AND status = 'AUTHORIZED' ORDER BY created_at, id LIMIT 1`,
    [orderId],
  );
  return { ...order, gatewayReference: (payments[0] as { gatewayReference: string } | undefined)?.gatewayReference ?? null };
}

/**
 * CHK-INT-01 (§5.9, FR-4.14), inside its transaction with the orders row
 * locked: sets orders.status and orders.updated_at, appends the
 * order_status_history row (from, to, reason) at the same instant, and, for
 * CANCELLED (FR-4.17), sets the AUTHORIZED payment to VOIDED. Returns the new
 * updated_at.
 */
export async function recordStatusChange(
  tx: Db,
  change: { orderId: string; from: OrderStatus; to: OrderStatus; reason: string | null },
): Promise<Date> {
  const { rows } = await tx.query(
    'UPDATE orders SET status = $2, updated_at = now() WHERE id = $1 RETURNING updated_at AS "updatedAt"',
    [change.orderId, change.to],
  );
  const updatedAt = (rows[0] as { updatedAt: Date }).updatedAt;
  await tx.query(
    `INSERT INTO order_status_history (order_id, from_status, to_status, reason, changed_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [change.orderId, change.from, change.to, change.reason, updatedAt],
  );
  if (change.to === 'CANCELLED') {
    await tx.query(`UPDATE payments SET status = 'VOIDED' WHERE order_id = $1 AND status = 'AUTHORIZED'`, [change.orderId]);
  }
  return updatedAt;
}

/** The order's lines (product, name, quantity, line total), in order (Table 6-4). */
export async function loadOrderLines(
  db: Db,
  orderId: string,
): Promise<{ productId: string; name: string; quantity: number; lineTotal: string }[]> {
  const { rows } = await db.query(
    `SELECT product_id AS "productId", product_name AS name, quantity, line_total::text AS "lineTotal"
     FROM order_items WHERE order_id = $1 ORDER BY position`,
    [orderId],
  );
  return rows as { productId: string; name: string; quantity: number; lineTotal: string }[];
}

/**
 * CHK-EXT-07, FR-1.21: one order with its items, payment, and status history,
 * or null if there's no order `orderId` owned by `userId`. §9.3: the two cases
 * are deliberately indistinguishable to the caller.
 */
export async function loadOrderDetail(db: Db, orderId: string, userId: string): Promise<OrderDetail | null> {
  const { rows } = await db.query(
    `SELECT o.id AS "orderId", o.status, o.created_at AS "createdAt",
       o.subtotal::text AS subtotal, o.tax::text AS tax, o.shipping_fee::text AS "shippingFee",
       o.total::text AS total, o.currency,
       a.line1, a.line2, a.city, a.region, a.postal_code, a.country
     FROM orders o JOIN order_shipping_addresses a ON a.id = o.shipping_address_id
     WHERE o.id = $1 AND o.user_id = $2`,
    [orderId, userId],
  );
  const row = rows[0] as OrderRow | undefined;
  if (!row) return null;

  const [items, payment, history] = await Promise.all([
    db.query(
      `SELECT product_id AS "productId", product_name AS name, quantity, unit_price::text AS "unitPrice",
         line_total::text AS "lineTotal"
       FROM order_items WHERE order_id = $1 ORDER BY position`,
      [orderId],
    ),
    db.query(
      'SELECT method, card_brand AS brand, card_last4 AS last4, status FROM payments WHERE order_id = $1 ORDER BY created_at, id',
      [orderId],
    ),
    db.query(
      `SELECT to_status AS status, changed_at AS "changedAt" FROM order_status_history
       WHERE order_id = $1 ORDER BY changed_at, id`,
      [orderId],
    ),
  ]);

  return {
    orderId: row.orderId,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    items: items.rows as LineItem[],
    subtotal: row.subtotal,
    tax: row.tax,
    shippingFee: row.shippingFee,
    total: row.total,
    currency: row.currency,
    shippingAddress: {
      line1: row.line1,
      line2: row.line2,
      city: row.city,
      region: row.region,
      postalCode: row.postal_code,
      country: row.country,
    },
    payment: toPaymentDisplay(payment.rows[0] as PaymentRow),
    statusHistory: (history.rows as { status: OrderStatus; changedAt: Date }[]).map((h) => ({
      status: h.status,
      changedAt: h.changedAt.toISOString(),
    })),
  };
}

/** CHK-EXT-08, FR-4.14, FR-4.15: the order's current status, or null under the same §9.3 rule. */
export async function loadOrderStatus(
  db: Db,
  orderId: string,
  userId: string,
): Promise<{ orderId: string; status: OrderStatus; statusUpdatedAt: string } | null> {
  const { rows } = await db.query(
    `SELECT id AS "orderId", status, updated_at AS "statusUpdatedAt"
     FROM orders WHERE id = $1 AND user_id = $2`,
    [orderId, userId],
  );
  const row = rows[0] as { orderId: string; status: OrderStatus; statusUpdatedAt: Date } | undefined;
  return row ? { ...row, statusUpdatedAt: row.statusUpdatedAt.toISOString() } : null;
}

/**
 * CHK-EXT-06, FR-1.20: a page of the user's own orders, newest first. Guest
 * orders have a null user_id, so they never appear here (§9.3).
 */
export async function listOrders(
  db: Db,
  userId: string,
  { page, pageSize, status }: { page: number; pageSize: number; status: OrderStatus | undefined },
): Promise<{ orders: OrderListItem[]; totalItems: number }> {
  const filter = status ? 'AND o.status = $2' : '';
  const params: unknown[] = status ? [userId, status] : [userId];
  const [count, page_] = await Promise.all([
    db.query(`SELECT count(*)::int AS n FROM orders o WHERE o.user_id = $1 ${filter}`, params),
    db.query(
      `SELECT o.id AS "orderId", o.status, o.total::text AS total, o.currency, o.created_at AS "createdAt",
         (SELECT COALESCE(sum(i.quantity), 0)::int FROM order_items i WHERE i.order_id = o.id) AS "itemCount"
       FROM orders o
       WHERE o.user_id = $1 ${filter}
       ORDER BY o.created_at DESC, o.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, (page - 1) * pageSize],
    ),
  ]);
  return {
    totalItems: (count.rows[0] as { n: number }).n,
    orders: (page_.rows as (Omit<OrderListItem, 'createdAt'> & { createdAt: Date })[]).map((o) => ({
      ...o,
      createdAt: o.createdAt.toISOString(),
    })),
  };
}

interface OrderRow {
  orderId: string;
  status: OrderStatus;
  createdAt: Date;
  subtotal: string;
  tax: string;
  shippingFee: string;
  total: string;
  currency: string;
  line1: string;
  line2: string | null;
  city: string;
  region: string;
  postal_code: string;
  country: string;
}

interface PaymentRow {
  method: string;
  brand: string | null;
  last4: string | null;
  status: PaymentDisplay['status'];
}

/** Table 6-2 payment; brand and last4 are null when the method has none (e.g. a digital wallet). */
export function toPaymentDisplay(row: PaymentRow): PaymentDisplay {
  return { method: row.method, brand: row.brand, last4: row.last4, status: row.status };
}
