import type { Db } from '@ecommerce/shared';

import { sessionExpired } from './errors.ts';
import type { AddressValidationResult } from './integrations/address-validation.ts';
import type { PaymentMethodDetails } from './integrations/payment-gateway.ts';
import type { Address } from './validation.ts';

// Checkout sessions: the state of the multi-step wizard (ICD §4.2, FR-4.1).
// address -> payment-method -> summary -> confirm. Each completed step pushes
// the expiry out by CHECKOUT_SESSION_TTL_SECONDS.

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
 * The cart's checkout session, or null if it has none. A session past its
 * expiry is marked EXPIRED and answers 410: the customer must start again at
 * the address step (ICD §4.2).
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
 * Step 1 (FR-4.2): records the shipping address, creating the session or
 * restarting it. Re-submitting the address clears any payment selection and
 * summary, since those were made for the old address (ICD §4.2). An expired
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

/** Step 2 (FR-4.5): records the payment method; clears any earlier summary. */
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

/** Step 3 (FR-4.7): the customer has seen the summary identified by `summaryVersion`. */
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

/** The order is placed. The single-use payment token is discarded. */
export async function markConfirmed(tx: Db, sessionId: string): Promise<void> {
  await tx.query(
    `UPDATE checkout_sessions SET step = 'CONFIRMED', payment_token = NULL, updated_at = now() WHERE id = $1`,
    [sessionId],
  );
}
