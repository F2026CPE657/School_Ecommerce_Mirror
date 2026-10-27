import type { Db } from '@ecommerce/shared';

import { sessionExpired } from './errors.ts';
import type { AddressValidationResult } from './integrations/address-validation.ts';
import type { PaymentMethodDetails } from './integrations/payment-gateway.ts';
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
//    after its most recent successful step; after that, calls return 410.
//  - Cardinality: at most one session per cart.
// ICD v1.2 gap (§5.2): v1.2 names the token column payment_token_ref and
// keeps card_brand/card_last4 as columns; here they are payment_token and a
// payment_method JSON object.

export type CheckoutStep = 'ADDRESS_COMPLETE' | 'PAYMENT_COMPLETE' | 'REVIEWED' | 'CONFIRMED' | 'EXPIRED';

export interface CheckoutSession {
  id: string;
  cartId: string;
  userId: string | null;
  step: CheckoutStep;
  shippingAddress: Address;
  addressValidation: AddressValidationResult;
  contactEmail: string | null;
  paymentMethod: PaymentMethodDetails | null;
  /** Never returned to clients. */
  paymentToken: string | null;
  summaryVersion: string | null;
  expiresAt: Date;
}

const COLUMNS = `id, cart_id AS "cartId", user_id AS "userId", step,
  shipping_address AS "shippingAddress", address_validation AS "addressValidation",
  contact_email AS "contactEmail", payment_method AS "paymentMethod",
  payment_token AS "paymentToken", summary_version AS "summaryVersion",
  expires_at AS "expiresAt"`;

/** `now() + ttl seconds`, with the TTL passed as parameter `$n`. */
const expiresIn = (n: number) => `now() + $${n}::int * interval '1 second'`;

/**
 * The cart's checkout session, or null if it has none. §4.2 Lifetime: a
 * session past its expiry is marked EXPIRED and answers 410
 * CHECKOUT_SESSION_EXPIRED; a new CHK-EXT-01 call starts a fresh session.
 * ICD v1.2 gap: §4.2 also discards the stored payment token on expiry; it is
 * kept here until the next address step clears it.
 */
export async function loadLiveSession(
  db: Db,
  cartId: string,
  { forUpdate = false } = {},
): Promise<CheckoutSession | null> {
  const { rows } = await db.query(
    `SELECT ${COLUMNS}, expires_at <= now() AS expired
     FROM checkout_sessions WHERE cart_id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [cartId],
  );
  const row = rows[0] as (CheckoutSession & { expired: boolean }) | undefined;
  if (!row) return null;
  const { expired, ...session } = row;
  if (session.step === 'EXPIRED' || (expired && session.step !== 'CONFIRMED')) {
    if (session.step !== 'EXPIRED') {
      await db.query(`UPDATE checkout_sessions SET step = 'EXPIRED', updated_at = now() WHERE id = $1`, [session.id]);
    }
    throw sessionExpired();
  }
  return session;
}

/**
 * CHK-EXT-01 (FR-4.2): records the shipping address, creating the session on
 * first use and updating it after that (§4.2 Cardinality). §4.2 Invalidation:
 * a new address clears any payment selection and summary version. An expired
 * session is replaced by a new one with a new checkoutId.
 */
export async function saveAddressStep(
  db: Db,
  values: {
    cartId: string;
    userId: string | null;
    address: Address;
    addressValidation: AddressValidationResult;
    contactEmail: string | null;
    ttlSeconds: number;
  },
): Promise<CheckoutSession> {
  const { rows } = await db.query(
    `INSERT INTO checkout_sessions
       (cart_id, user_id, step, shipping_address, address_validation, contact_email, expires_at)
     VALUES ($1, $2, 'ADDRESS_COMPLETE', $3::jsonb, $4, $5, ${expiresIn(6)})
     ON CONFLICT (cart_id) DO UPDATE SET
       id = CASE WHEN checkout_sessions.step = 'EXPIRED' OR checkout_sessions.expires_at <= now()
                 THEN gen_random_uuid() ELSE checkout_sessions.id END,
       user_id = EXCLUDED.user_id,
       step = 'ADDRESS_COMPLETE',
       shipping_address = EXCLUDED.shipping_address,
       address_validation = EXCLUDED.address_validation,
       contact_email = EXCLUDED.contact_email,
       payment_method = NULL,
       payment_token = NULL,
       summary_version = NULL,
       expires_at = EXCLUDED.expires_at,
       updated_at = now()
     RETURNING ${COLUMNS}`,
    [
      values.cartId,
      values.userId,
      JSON.stringify(values.address),
      values.addressValidation,
      values.contactEmail,
      values.ttlSeconds,
    ],
  );
  return rows[0] as CheckoutSession;
}

/**
 * CHK-EXT-03 (FR-4.5, FR-4.6): step = PAYMENT_COMPLETE, storing the token and
 * its description without charging it; clears any earlier summary (§4.2).
 */
export async function savePaymentStep(
  db: Db,
  sessionId: string,
  paymentMethod: PaymentMethodDetails,
  paymentToken: string,
  ttlSeconds: number,
): Promise<CheckoutSession> {
  const { rows } = await db.query(
    `UPDATE checkout_sessions
     SET step = 'PAYMENT_COMPLETE', payment_method = $2::jsonb, payment_token = $3,
         summary_version = NULL, expires_at = ${expiresIn(4)}, updated_at = now()
     WHERE id = $1
     RETURNING ${COLUMNS}`,
    [sessionId, JSON.stringify(paymentMethod), paymentToken, ttlSeconds],
  );
  return rows[0] as CheckoutSession;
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
  return rows[0] as CheckoutSession;
}

/** §4.3 step 3: step = CONFIRMED. §9.2: the single-use payment token is discarded. */
export async function markConfirmed(tx: Db, sessionId: string): Promise<void> {
  await tx.query(
    `UPDATE checkout_sessions SET step = 'CONFIRMED', payment_token = NULL, updated_at = now() WHERE id = $1`,
    [sessionId],
  );
}
