// Cart identification (Cart ICD v1.2 §4): reads the request's credentials
// and resolves the acting cart. Used by every client-facing route (CART-EXT-
// 01..04) and by CART-INT-01, so they all resolve a cart the same way.
// Implements SRS v1.2 FR-3.5 (a user's persistent cart) and FR-3.6 (a guest's
// session-token cart that lapses after GUEST_CART_TTL_SECONDS unused);
// docs/srs.md. When both credentials are sent the bearer token decides the
// cart; the guest-cart merge (FR-3.12, ICD §4.1) runs first, in merge.ts
// (resolveCartWithMerge).

import { createHash, randomBytes } from 'node:crypto';

import type { Request } from 'express';

import { CART_SESSION_TOKEN_HEADER, authenticateOrThrow } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

import type { AuthConfig } from './auth.ts';

/** The guest cart credential, sent on requests and returned when a cart is issued (ICD §4). */
export const SESSION_TOKEN_HEADER = CART_SESSION_TOKEN_HEADER;

/**
 * The credentials a request carries (ICD §4). Each is optional: none, a
 * verified access token, a guest session token, or both.
 */
export interface Credentials {
  /** The verified access token's `sub`: the registered user. */
  userId?: string;
  /** The X-Cart-Session-Token header, as sent. */
  sessionToken?: string;
}

/**
 * The guest-cart merge outcome (ICD §4.1, Table 6-1), present only on the
 * response to the request that triggered a merge (FR-3.12; merge.ts).
 */
export interface MergeResult {
  merged: true;
  adjustedProductIds: string[];
}

/** The acting cart, as resolveCart found or created it. */
export interface ResolvedCart {
  cartId: string;
  /**
   * The new guest's session token, when this request created a guest cart;
   * the caller returns it in the X-Cart-Session-Token response header once
   * the cart is committed.
   */
  issuedSessionToken?: string;
  /** Set when this request merged a guest cart (ICD §4.1; FR-3.12). */
  merge?: MergeResult;
}

export interface ResolveOptions {
  /**
   * Create the cart if none resolves: true on CART-EXT-01..04, false on
   * CART-INT-01, which never creates one (ICD §5.4).
   */
  create: boolean;
  /** GUEST_CART_TTL_SECONDS: how long an unused guest cart stays ACTIVE. */
  guestCartTtlSeconds: number;
}

/**
 * Reads the request's credentials. An Authorization header that isn't a
 * valid access token (shared RS256 verifier, SDD v1.2 §4.5.2) is 401
 * UNAUTHORIZED whatever the cause (SDD §5.4); it is never treated as a guest
 * request. An empty X-Cart-Session-Token counts as absent.
 */
export function readCredentials(req: Request, auth: AuthConfig): Credentials {
  const verified = authenticateOrThrow(req, auth.jwtPublicKey);
  const sessionToken = req.get(SESSION_TOKEN_HEADER) || undefined;
  return {
    ...(verified ? { userId: verified.claims.sub } : {}),
    ...(sessionToken ? { sessionToken } : {}),
  };
}

/**
 * Resolves the acting cart (ICD §4) on `db`, which may be a transaction.
 * - With an access token: the user's ACTIVE cart (FR-3.5), found by account
 *   so it persists across sessions and devices. A session token also sent is
 *   ignored here: any guest-cart merge it calls for (FR-3.12) has already
 *   run (merge.ts, resolveCartWithMerge).
 * - Otherwise, with a session token: the ACTIVE, unexpired guest cart whose
 *   session_token_hash matches (FR-3.6). Using it pushes expires_at to
 *   GUEST_CART_TTL_SECONDS from now; a token whose cart has lapsed marks that
 *   cart EXPIRED.
 * - If nothing resolves: with `create`, a new user cart, or a new guest cart
 *   with a newly issued session token; without, null.
 */
export async function resolveCart(db: Db, creds: Credentials, options: ResolveOptions & { create: true }): Promise<ResolvedCart>;
export async function resolveCart(db: Db, creds: Credentials, options: ResolveOptions): Promise<ResolvedCart | null>;
export async function resolveCart(db: Db, creds: Credentials, { create, guestCartTtlSeconds }: ResolveOptions): Promise<ResolvedCart | null> {
  if (creds.userId !== undefined) {
    const existing = await findUserCart(db, creds.userId);
    if (existing) return { cartId: existing };
    return create ? { cartId: await createUserCart(db, creds.userId) } : null;
  }

  if (creds.sessionToken !== undefined) {
    const existing = await findGuestCart(db, creds.sessionToken, guestCartTtlSeconds);
    if (existing) return { cartId: existing };
  }
  if (!create) return null;

  // FR-3.6: a new guest cart and its session token. The token is 256 random
  // bits from the CSPRNG; only its SHA-256 hash is stored.
  const sessionToken = randomBytes(32).toString('base64url');
  const { rows } = await db.query(
    `INSERT INTO carts (session_token_hash, expires_at)
     VALUES ($1, now() + ($2::integer * interval '1 second'))
     RETURNING id`,
    [hashSessionToken(sessionToken), guestCartTtlSeconds],
  );
  return { cartId: (rows[0] as { id: string }).id, issuedSessionToken: sessionToken };
}

/** Only the hash is stored, so a database leak doesn't leak usable tokens (ICD §4, Table 6-3). */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** FR-3.5: the user's ACTIVE cart, if any. */
async function findUserCart(db: Db, userId: string): Promise<string | null> {
  const { rows } = await db.query(`SELECT id FROM carts WHERE user_id = $1 AND status = 'ACTIVE'`, [userId]);
  return (rows[0] as { id: string } | undefined)?.id ?? null;
}

/** FR-3.5: creates the user's account-linked cart, or returns the one they have. */
export async function createUserCart(db: Db, userId: string): Promise<string> {
  // Another request may be creating the same user's cart right now; the
  // partial unique index lets only one win, and the loser reads the winner's.
  const { rows } = await db.query(
    `INSERT INTO carts (user_id) VALUES ($1)
     ON CONFLICT (user_id) WHERE status = 'ACTIVE' DO NOTHING
     RETURNING id`,
    [userId],
  );
  const id = (rows[0] as { id: string } | undefined)?.id ?? (await findUserCart(db, userId));
  if (!id) throw new Error(`could not create a cart for user ${userId}`);
  return id;
}

/**
 * FR-3.6: the guest's ACTIVE, unexpired cart, if any. Using it extends its
 * life: expires_at becomes GUEST_CART_TTL_SECONDS from now (sliding
 * inactivity window, ICD Table 6-3).
 */
async function findGuestCart(db: Db, sessionToken: string, ttlSeconds: number): Promise<string | null> {
  const hash = hashSessionToken(sessionToken);
  const { rows } = await db.query(
    `UPDATE carts SET expires_at = now() + ($2::integer * interval '1 second')
     WHERE session_token_hash = $1 AND status = 'ACTIVE' AND expires_at > now()
     RETURNING id`,
    [hash, ttlSeconds],
  );
  const id = (rows[0] as { id: string } | undefined)?.id;
  if (id) return id;
  // Unknown, no longer ACTIVE, or lapsed; if lapsed, record that.
  await db.query(
    `UPDATE carts SET status = 'EXPIRED', updated_at = now()
     WHERE session_token_hash = $1 AND status = 'ACTIVE' AND expires_at <= now()`,
    [hash],
  );
  return null;
}
