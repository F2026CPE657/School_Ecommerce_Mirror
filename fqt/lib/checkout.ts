import { randomUUID } from 'node:crypto';

import { api, expectStatus } from './http.ts';
import type { ApiResponse, Caller } from './http.ts';
import { lit } from './catalog.ts';
import { psql } from './kube.ts';

// The checkout steps (CHK-EXT-01 to 05) as one call or one at a time, the
// payment tokens the release stub understands (services/checkout/README.md),
// and the test-only failure triggers (fqt/README.md, "How Some Steps Work").

export const ADDRESS = {
  line1: '12 Orchard Lane',
  line2: null,
  city: 'Huntsville',
  region: 'AL',
  postalCode: '35801',
  country: 'US',
} as const;

/** Payment tokens: the text picks the stub gateway's answer (services/checkout/README.md). */
export const TOKENS = {
  approve: 'tok_visa',
  mastercard: 'tok_mastercard',
  wallet: 'tok_wallet',
  declineFunds: 'tok_decline_insufficient_funds',
  declineExpired: 'tok_decline_expired',
  declineDoNotHonor: 'tok_decline_do_not_honor',
  decline: 'tok_decline',
  unavailable: 'tok_unavailable',
  timeout: 'tok_timeout',
  invalid: 'tok_invalid',
  lostResponse: 'tok_visa_lost_response',
  lostResponseVoidFails: 'tok_visa_lost_response_void_fails_once',
  voidFailsOnce: 'tok_visa_void_fails_once',
  delay8s: 'tok_visa_delay_8s',
} as const;

/** Adds a product to the caller's cart; returns the response (a guest's first add sets the cart token). */
export function addToCart(caller: Caller, productId: string, quantity = 1): Promise<ApiResponse> {
  return api('POST', '/cart/items', { as: caller, body: { productId, quantity } });
}

/** A new guest with one product in the cart; returns the guest's caller. */
export async function newGuest(productId: string, quantity = 1): Promise<Caller> {
  const res = await addToCart({}, productId, quantity);
  expectStatus(res, 201);
  const cartToken = res.headers.get('x-cart-session-token');
  if (!cartToken) throw new Error('no X-Cart-Session-Token on a guest add');
  return { cartToken };
}

export interface CheckoutOptions {
  address?: Record<string, unknown>;
  savedAddressId?: string;
  /** Required for a guest. */
  contactEmail?: string;
  method?: 'CARD' | 'DIGITAL_WALLET';
  token?: string;
  idempotencyKey?: string;
}

export function submitAddress(caller: Caller, o: CheckoutOptions = {}): Promise<ApiResponse> {
  const body: Record<string, unknown> = o.savedAddressId ? { savedAddressId: o.savedAddressId } : { address: o.address ?? ADDRESS };
  if (o.contactEmail) body.contactEmail = o.contactEmail;
  return api('POST', '/checkout/address', { as: caller, body });
}

export function choosePayment(caller: Caller, o: CheckoutOptions = {}): Promise<ApiResponse> {
  return api('POST', '/checkout/payment-method', {
    as: caller,
    body: { method: o.method ?? 'CARD', paymentToken: o.token ?? TOKENS.approve },
  });
}

export function summary(caller: Caller): Promise<ApiResponse> {
  return api('GET', '/checkout/summary', { as: caller });
}

export function confirm(caller: Caller, summaryVersion: string, idempotencyKey: string = randomUUID()): Promise<ApiResponse> {
  return api('POST', '/checkout/confirm', {
    as: caller,
    body: { summaryVersion },
    headers: { 'Idempotency-Key': idempotencyKey },
    timeoutMs: 60_000,
  });
}

/** Address, payment, and summary; returns the summaryVersion, ready to confirm. */
export async function prepareCheckout(caller: Caller, o: CheckoutOptions = {}): Promise<string> {
  expectStatus(await submitAddress(caller, o), 200);
  expectStatus(await choosePayment(caller, o), 200);
  const s = await summary(caller);
  expectStatus(s, 200);
  return s.body.summaryVersion as string;
}

/** The whole checkout; returns the confirmation response (201 on success). */
export async function checkout(caller: Caller, o: CheckoutOptions = {}): Promise<ApiResponse> {
  return confirm(caller, await prepareCheckout(caller, o), o.idempotencyKey);
}

/**
 * Installs a test-only trigger that makes one write in the order transaction
 * fail (fqt/README.md; E-37, G-28 to G-31), runs `work`, and always drops it.
 * `table` is schema-qualified; `event` is INSERT, UPDATE, or DELETE.
 */
export async function withFailingWrite<T>(table: string, event: 'INSERT' | 'UPDATE' | 'DELETE', work: () => Promise<T>): Promise<T> {
  const name = `fqt_fail_${table.replace('.', '_')}_${event.toLowerCase()}`;
  psql(
    `CREATE OR REPLACE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'FQT forced failure on ${event} ${table}'; END $$;
     DROP TRIGGER IF EXISTS ${name} ON ${table};
     CREATE TRIGGER ${name} BEFORE ${event} ON ${table} FOR EACH ROW EXECUTE FUNCTION public.${name}();`,
  );
  try {
    return await work();
  } finally {
    psql(`DROP TRIGGER IF EXISTS ${name} ON ${table}; DROP FUNCTION IF EXISTS public.${name}();`);
  }
}

/** The order's row and its payment, read with psql. */
export function orderRecord(orderId: string): { status: string; userId: string; paymentStatus: string; amount: string; total: string } | undefined {
  const row = psql(
    `SELECT o.status, coalesce(o.user_id::text, ''), coalesce(p.status, ''), coalesce(p.amount::text, ''), o.total::text
       FROM checkout.orders o LEFT JOIN checkout.payments p ON p.order_id = o.id
      WHERE o.id = ${lit(orderId)};`,
    { readOnly: true },
  )[0];
  if (!row) return undefined;
  const [status, userId, paymentStatus, amount, total] = row as [string, string, string, string, string];
  return { status, userId, paymentStatus, amount, total };
}
