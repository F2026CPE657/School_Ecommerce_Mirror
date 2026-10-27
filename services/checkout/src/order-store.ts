import type { Db } from '@ecommerce/shared';

import type { PaymentMethodDetails } from './integrations/payment-gateway.ts';
import type { Totals } from './money.ts';
import type { Address } from './validation.ts';

// Persistence for orders, order items, status history, and payments
// (Checkout ICD v1.2 §5.2; Tables 6-2 to 6-6).
// "ICD" and bare § and Table references here are to the Checkout/Order
// Service ICD v1.2 (docs/icd/checkout-order-service.md).
// Implements SRS v1.2 (docs/srs.md) FR-1.19 to FR-1.21 (order history),
// FR-4.10, FR-4.11 (persistent order record), FR-4.14 (status tracking,
// partial), FR-4.15 (status lookup), and the §3.4 order entities.
// ICD v1.2 gaps (§5.2), still the ICD v1.0 layout:
//  - The tables are in the public schema, reached with the PG* variables;
//    v1.2 puts them in a "checkout" schema reached with CHECKOUT_DB_URL.
//  - The address snapshot is columns on orders (ship_*); v1.2 uses an
//    order_shipping_addresses table referenced by orders.shipping_address_id.
//  - Some columns are named differently: order_items.name (v1.2:
//    product_name), payments.brand/last4 (v1.2: card_brand/card_last4), and
//    orders.status_updated_at (v1.2: updated_at). order_status_history has
//    only status (v1.2: from_status, to_status, reason).

export type OrderStatus = 'PLACED' | 'PROCESSING' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED';
export const ORDER_STATUSES: readonly OrderStatus[] = ['PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'];

/** Table 6-2 items[]: productId, name, quantity, unitPrice, lineTotal. */
export interface LineItem {
  productId: string;
  name: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
}

/**
 * Table 6-2 payment: method, brand, last4, and status (Table 6-5). ICD v1.2
 * gap: Table 6-5 allows only AUTHORIZED and VOIDED (no capture in this
 * release); CAPTURED is still accepted here from ICD v1.0.
 */
export interface PaymentDisplay {
  method: string;
  brand?: string;
  last4?: string;
  status: 'AUTHORIZED' | 'CAPTURED' | 'VOIDED';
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
 * with its address snapshot, its order items (Table 6-4), and its first
 * status-history entry. Each item's name and unit price are copied from the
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
    cartId: string;
    contactEmail: string | null;
    totals: Totals;
    shippingAddress: Address;
    items: LineItem[];
  },
): Promise<Date> {
  const { totals: t, shippingAddress: a } = order;
  const { rows } = await tx.query(
    `INSERT INTO orders
       (id, user_id, cart_id, contact_email, status, subtotal, tax, shipping_fee, total, currency,
        ship_line1, ship_line2, ship_city, ship_region, ship_postal_code, ship_country)
     VALUES ($1, $2, $3, $4, 'PLACED', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     RETURNING created_at AS "createdAt"`,
    [
      order.orderId, order.userId, order.cartId, order.contactEmail,
      t.subtotal, t.tax, t.shippingFee, t.total, t.currency,
      a.line1, a.line2, a.city, a.region, a.postalCode, a.country,
    ],
  );
  const createdAt = (rows[0] as { createdAt: Date }).createdAt;

  await tx.query(
    `INSERT INTO order_items (order_id, position, product_id, name, quantity, unit_price, line_total)
     SELECT $1, i.position, i.product_id, i.name, i.quantity, i.unit_price, i.line_total
     FROM unnest($2::int[], $3::uuid[], $4::text[], $5::int[], $6::numeric[], $7::numeric[])
       AS i(position, product_id, name, quantity, unit_price, line_total)`,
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

  // FR-4.14: the status history (backing CHK-EXT-07 statusHistory) starts at PLACED.
  // (partial: nothing updates the status afterwards; CHK-INT-01 is missing.)
  await tx.query(`INSERT INTO order_status_history (order_id, status, changed_at) VALUES ($1, 'PLACED', $2)`, [
    order.orderId,
    createdAt,
  ]);
  return createdAt;
}

/**
 * §4.3 step 3, Table 6-5: inserts the Payment row with status AUTHORIZED.
 * Display attributes only: no card number, CVV, or payment token is stored
 * (§9.2, TC-SEC-004).
 */
export async function insertPayment(
  tx: Db,
  payment: { orderId: string; gatewayReference: string; method: PaymentMethodDetails; amount: string; currency: string },
): Promise<void> {
  const m = payment.method;
  await tx.query(
    `INSERT INTO payments
       (order_id, gateway_reference, method, brand, last4, expiry_month, expiry_year, status, amount, currency)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'AUTHORIZED', $8, $9)`,
    [
      payment.orderId, payment.gatewayReference, m.method, m.brand ?? null, m.last4 ?? null,
      m.expiryMonth ?? null, m.expiryYear ?? null, payment.amount, payment.currency,
    ],
  );
}

/**
 * CHK-EXT-07, FR-1.21: one order with its items, payment, and status history,
 * or null if there's no order `orderId` owned by `userId`. §9.3: the two cases
 * are deliberately indistinguishable to the caller.
 */
export async function loadOrderDetail(db: Db, orderId: string, userId: string): Promise<OrderDetail | null> {
  const { rows } = await db.query(
    `SELECT id AS "orderId", status, created_at AS "createdAt",
       subtotal::text AS subtotal, tax::text AS tax, shipping_fee::text AS "shippingFee",
       total::text AS total, currency,
       ship_line1, ship_line2, ship_city, ship_region, ship_postal_code, ship_country
     FROM orders WHERE id = $1 AND user_id = $2`,
    [orderId, userId],
  );
  const row = rows[0] as OrderRow | undefined;
  if (!row) return null;

  const [items, payment, history] = await Promise.all([
    db.query(
      `SELECT product_id AS "productId", name, quantity, unit_price::text AS "unitPrice", line_total::text AS "lineTotal"
       FROM order_items WHERE order_id = $1 ORDER BY position`,
      [orderId],
    ),
    db.query('SELECT method, brand, last4, status FROM payments WHERE order_id = $1', [orderId]),
    db.query(
      `SELECT status, changed_at AS "changedAt" FROM order_status_history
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
      line1: row.ship_line1,
      line2: row.ship_line2,
      city: row.ship_city,
      region: row.ship_region,
      postalCode: row.ship_postal_code,
      country: row.ship_country,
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
    `SELECT id AS "orderId", status, status_updated_at AS "statusUpdatedAt"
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
  ship_line1: string;
  ship_line2: string | null;
  ship_city: string;
  ship_region: string;
  ship_postal_code: string;
  ship_country: string;
}

interface PaymentRow {
  method: string;
  brand: string | null;
  last4: string | null;
  status: PaymentDisplay['status'];
}

/** Table 6-2 payment; omits brand/last4 when the method has none (e.g. a digital wallet). */
export function toPaymentDisplay(row: PaymentRow): PaymentDisplay {
  return {
    method: row.method,
    ...(row.brand ? { brand: row.brand } : {}),
    ...(row.last4 ? { last4: row.last4 } : {}),
    status: row.status,
  };
}
