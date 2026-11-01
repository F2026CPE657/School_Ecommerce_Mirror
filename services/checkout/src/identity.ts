// Caller identification: verifies the access token or the guest cart token.
// Implements SRS v1.2 (docs/srs.md) FR-3.7 (guests may check out with a cart
// token) and §3.6.3 (RS256 JWT verified with Auth's public key by the shared
// verifier, SDD v1.2 §4.5.2).
// "ICD" and bare § references here are to the Checkout/Order Service ICD
// v1.2 (docs/icd/checkout-order-service.md) unless another ICD is named.

import { createHash } from 'node:crypto';

import type { Request } from 'express';

import { CART_SESSION_TOKEN_HEADER, authenticateOrThrow } from '@ecommerce/shared';

import { unauthorized } from './errors.ts';

/** The guest cart credential issued by the Cart Service (Cart Service ICD §4). */
export const SESSION_TOKEN_HEADER = CART_SESSION_TOKEN_HEADER;

/**
 * How access tokens are verified (ICD v1.2 §5.4, per Auth Service ICD §4.3):
 * by the shared verifier with `jwtPublicKey` (JWT_PUBLIC_KEY) -- RS256 only,
 * an unexpired exp, iss freshcart-auth-service, token_type "access", and the
 * sub, email, and email_verified claims.
 */
export interface TokenConfig {
  jwtPublicKey: string;
}

/** Who a request is acting for (ICD v1.2 §4.1, Identification and Trust Model). */
export type Identity =
  | {
      kind: 'user';
      userId: string;
      /** The token's `email` claim, used for the confirmation email. */
      email: string;
      /**
       * Forwarded to the Auth Service for the saved-address lookup (AUTH-INT-01)
       * and to the Cart Service's CART-INT-01.
       */
      accessToken: string;
      /**
       * A guest X-Cart-Session-Token sent alongside the access token, if any.
       * Forwarded to CART-INT-01 with the access token, so the Cart Service
       * merges that guest cart into the user's cart (ICD v1.2 §4.1).
       */
      cartSessionToken?: string;
    }
  | {
      kind: 'guest';
      /** The X-Cart-Session-Token itself, forwarded to CART-INT-01 (§5.3). */
      sessionToken: string;
      /** SHA-256 of the session token, as the Cart Service stores it. */
      sessionTokenHash: string;
    };

/**
 * ICD v1.2 §4.1: identifies the caller. A bearer access token means a
 * registered user (all of CHK-EXT-01 to 08); failing that, and only where
 * `allowGuest` (CHK-EXT-01 to 05, guest checkout FR-3.7), an
 * X-Cart-Session-Token means a guest. Anything else, including any missing,
 * invalid, or expired access token, is 401 UNAUTHORIZED (SDD §5.4).
 * A request with both headers is treated as authenticated; the guest token
 * is kept so both credentials are forwarded to CART-INT-01, where the Cart
 * Service merges the guest cart into the user's cart (§4.1, §5.3).
 */
export function identify(req: Request, tokens: TokenConfig, { allowGuest }: { allowGuest: boolean }): Identity {
  const verified = authenticateOrThrow(req, tokens.jwtPublicKey, {
    toError: () => unauthorized('Access token is invalid or expired.'),
  });
  const sessionToken = req.get(SESSION_TOKEN_HEADER) || undefined;
  if (verified) {
    return {
      kind: 'user',
      userId: verified.claims.sub,
      email: verified.claims.email,
      accessToken: verified.token,
      ...(allowGuest && sessionToken ? { cartSessionToken: sessionToken } : {}),
    };
  }

  if (allowGuest && sessionToken) {
    return { kind: 'guest', sessionToken, sessionTokenHash: hashSessionToken(sessionToken) };
  }
  throw unauthorized();
}

/** Same hash the Cart Service stores (Cart Service ICD §4), so both find the same cart. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The caller identity that §9.6 scopes each Idempotency-Key to. */
export function identityKey(identity: Identity): string {
  return identity.kind === 'user' ? `user:${identity.userId}` : `guest:${identity.sessionTokenHash}`;
}
