import type { Db } from '@ecommerce/shared';

import { sessionExpired } from './errors.ts';
import type { Identity } from './identity.ts';
import type { Address } from './validation.ts';

// Implements SRS v1.2 (docs/srs.md) FR-4.1 (multi-step checkout state),
// FR-4.2, FR-4.5, FR-4.6, FR-4.9 (per-step storage).
// "ICD" and bare § and Table references here are to the Checkout/Order
// Service ICD v1.2 (docs/icd/checkout-order-service.md).
//
// Checkout sessions (Checkout ICD v1.2 §4.2, Table 6-1; FR-4.1): a short-lived record
// of one checkout attempt against one active cart, holding the shipping
// address, payment selection, and current step.
//  - Ordering: address -> payment-method -> summary -> confirm.
//  - Invalidation: re-submitting a step clears every later one.
//  - Lifetime: a session expires CHECKOUT_SESSION_TTL_SECONDS (default 1,800)
//    after its most recent successful step; after that, calls return 410 and
//    the stored payment token is discarded.
//  - Cardinality: at most one open (not CONFIRMED or EXPIRED) session per
//    cart, enforced by a partial unique index (§5.2).
// Storage (§5.2 checkout_sessions): the payment selection is payment_method
// plus card_brand and card_last4, the only card data held (no expiry date);
// the gateway's single-use token is payment_token_ref. user_id (registered)
// or session_token_hash (guest) records who opened the session, and is how
// CHK-EXT-03, -04, and -05 find it (§4.1). source_address_id (migration 002)
// carries a chosen saved address's id to the order's address snapshot.

export type CheckoutStep = 'ADDRESS_COMPLETE' | 'PAYMENT_COMPLETE' | 'REVIEWED' | 'CONFIRMED' | 'EXPIRED';

/** The payment selection as stored and shown (Table 6-1 paymentMethod): method, brand, last4. */
export interface StoredPaymentMethod {
  method: string;
  brand: string | null;
  last4: string | null;
}

export interface CheckoutSession {
  id: string;
  cartId: string;
  userId: string | null;
  step: CheckoutStep;
  shippingAddress: Address;
  /** The saved address the shipping address was copied from (FR-4.4), if any. */
  sourceAddressId: string | null;
  contactEmail: string;
  paymentMethod: StoredPaymentMethod | null;
  /** payment_token_ref. Never returned to clients. */
  paymentToken: string | null;
  summaryVersion: string | null;
  expiresAt: Date;
}

const COLUMNS = `id, cart_id, user_id, step, shipping_address, source_address_id, contact_email,
  payment_method, card_brand, card_last4, payment_token_ref, summary_version, expires_at`;

interface SessionRow {
  id: string;
  cart_id: string;
  user_id: string | null;
  step: CheckoutStep;
  shipping_address: Address;
  source_address_id: string | null;
  contact_email: string;
  payment_method: string | null;
  card_brand: string | null;
  card_last4: string | null;
  payment_token_ref: string | null;
  summary_version: string | null;
  expires_at: Date;
}

function toSession(row: SessionRow): CheckoutSession {
  return {
    id: row.id,
    cartId: row.cart_id,
    userId: row.user_id,
    step: row.step,
    shippingAddress: row.shipping_address,
    sourceAddressId: row.source_address_id,
    contactEmail: row.contact_email,
    paymentMethod: row.payment_method
      ? { method: row.payment_method, brand: row.card_brand, last4: row.card_last4 }
      : null,
    paymentToken: row.payment_token_ref,
    summaryVersion: row.summary_version,
    expiresAt: row.expires_at,
  };
}

/** `now() + ttl seconds`, with the TTL passed as parameter `$n`. */
const expiresIn = (n: number) => `now() + $${n}::int * interval '1 second'`;

/** CONFIRMED and EXPIRED sessions are closed; any other step is open (§5.2). */
const OPEN = `step NOT IN ('CONFIRMED', 'EXPIRED')`;

/**
 * The caller's checkout session (§4.1, §5.2): the session opened by this
 * identity -- user_id for a registered user, session_token_hash for a guest
 * -- optionally limited to `cartId`. Its open session if there is one, else
 * its most recent closed one; null if it has none.
 *
 * §4.2 Lifetime: a session past its expiry answers 410
 * CHECKOUT_SESSION_EXPIRED. With `markExpired` (the default) it is first
 * marked EXPIRED and its payment token discarded (payment_token_ref = NULL)
 * on `db`. That write must not run inside a transaction that then rolls back,
 * so the confirm transaction passes `markExpired: false` and relies on the
 * check made before it opened (CHK-13). A new CHK-EXT-01 call starts a fresh
 * session.
 */
export async function findSession(
  db: Db,
  identity: Identity,
  { cartId, forUpdate = false, markExpired = true }: { cartId?: string; forUpdate?: boolean; markExpired?: boolean } = {},
): Promise<CheckoutSession | null> {
  const owner = identity.kind === 'user' ? 'user_id = $1' : 'session_token_hash = $1';
  const ownerValue = identity.kind === 'user' ? identity.userId : identity.sessionTokenHash;
  const { rows } = await db.query(
    `SELECT ${COLUMNS}, expires_at <= now() AS expired
     FROM checkout_sessions
     WHERE ${owner} AND ($2::uuid IS NULL OR cart_id = $2::uuid)
     ORDER BY (${OPEN}) DESC, updated_at DESC
     LIMIT 1 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [ownerValue, cartId ?? null],
  );
  const row = rows[0] as (SessionRow & { expired: boolean }) | undefined;
  if (!row) return null;
  const { expired, ...stored } = row;
  const session = toSession(stored);
  if (session.step === 'EXPIRED' || (expired && session.step !== 'CONFIRMED')) {
    if (markExpired && (session.step !== 'EXPIRED' || session.paymentToken !== null)) {
      await expireSession(db, session.id);
    }
    throw sessionExpired();
  }
  return session;
}

/** §4.2 Lifetime, §9.2: marks the session EXPIRED and discards its payment token. */
export async function expireSession(db: Db, sessionId: string): Promise<void> {
  await db.query(
    `UPDATE checkout_sessions SET step = 'EXPIRED', payment_token_ref = NULL, updated_at = now()
     WHERE id = $1 AND step <> 'CONFIRMED'`,
    [sessionId],
  );
}

/**
 * CHK-EXT-01 (FR-4.2): records the shipping address, creating the session on
 * first use and updating the cart's open session after that (§4.2
 * Cardinality). §4.2 Invalidation: a new address clears any payment
 * selection and summary version. An expired session is replaced by a new one
 * with a new checkoutId. user_id (registered) or session_token_hash (guest)
 * records who opened it (§5.2); source_address_id the saved address used, if
 * any (FR-4.4).
 */
export async function saveAddressStep(
  db: Db,
  values: {
    cartId: string;
    userId: string | null;
    sessionTokenHash: string | null;
    address: Address;
    sourceAddressId: string | null;
    contactEmail: string;
    ttlSeconds: number;
  },
): Promise<CheckoutSession> {
  const { rows } = await db.query(
    `INSERT INTO checkout_sessions
       (cart_id, user_id, session_token_hash, step, shipping_address, source_address_id, contact_email, expires_at)
     VALUES ($1, $2, $3, 'ADDRESS_COMPLETE', $4::jsonb, $5, $6, ${expiresIn(7)})
     ON CONFLICT (cart_id) WHERE ${OPEN} DO UPDATE SET
       id = CASE WHEN checkout_sessions.expires_at <= now()
                 THEN gen_random_uuid() ELSE checkout_sessions.id END,
       user_id = EXCLUDED.user_id,
       session_token_hash = EXCLUDED.session_token_hash,
       step = 'ADDRESS_COMPLETE',
       shipping_address = EXCLUDED.shipping_address,
       source_address_id = EXCLUDED.source_address_id,
       contact_email = EXCLUDED.contact_email,
       payment_method = NULL,
       card_brand = NULL,
       card_last4 = NULL,
       payment_token_ref = NULL,
       summary_version = NULL,
       expires_at = EXCLUDED.expires_at,
       updated_at = now()
     RETURNING ${COLUMNS}`,
    [
      values.cartId,
      values.userId,
      values.sessionTokenHash,
      JSON.stringify(values.address),
      values.sourceAddressId,
      values.contactEmail,
      values.ttlSeconds,
    ],
  );
  return toSession(rows[0] as SessionRow);
}

/**
 * CHK-EXT-03 (FR-4.5, FR-4.6): step = PAYMENT_COMPLETE, storing the token and
 * its display attributes (method, brand, last4; never the expiry date)
 * without charging it; clears any earlier summary (§4.2).
 */
export async function savePaymentStep(
  db: Db,
  sessionId: string,
  paymentMethod: StoredPaymentMethod,
  paymentToken: string,
  ttlSeconds: number,
): Promise<CheckoutSession> {
  const { rows } = await db.query(
    `UPDATE checkout_sessions
     SET step = 'PAYMENT_COMPLETE', payment_method = $2, card_brand = $3, card_last4 = $4,
         payment_token_ref = $5, summary_version = NULL, expires_at = ${expiresIn(6)}, updated_at = now()
     WHERE id = $1
     RETURNING ${COLUMNS}`,
    [sessionId, paymentMethod.method, paymentMethod.brand, paymentMethod.last4, paymentToken, ttlSeconds],
  );
  return toSession(rows[0] as SessionRow);
}

/** CHK-EXT-04 (FR-4.9): step = REVIEWED, storing the summary version the customer saw. */
export async function saveReviewStep(
  db: Db,
  sessionId: string,
  summaryVersion: string,
  ttlSeconds: number,
): Promise<CheckoutSession> {
  const { rows } = await db.query(
    `UPDATE checkout_sessions
     SET step = 'REVIEWED', summary_version = $2, expires_at = ${expiresIn(3)}, updated_at = now()
     WHERE id = $1
     RETURNING ${COLUMNS}`,
    [sessionId, summaryVersion, ttlSeconds],
  );
  return toSession(rows[0] as SessionRow);
}

/** §4.3 step 3: step = CONFIRMED. §9.2: the single-use payment token is discarded. */
export async function markConfirmed(tx: Db, sessionId: string): Promise<void> {
  await tx.query(
    `UPDATE checkout_sessions SET step = 'CONFIRMED', payment_token_ref = NULL, updated_at = now() WHERE id = $1`,
    [sessionId],
  );
}
