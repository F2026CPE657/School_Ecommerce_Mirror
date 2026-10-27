// Caller identification: verifies the access token or the guest cart token.
// Implements SRS v1.2 (docs/srs.md) FR-3.7 (guests may check out with a cart
// token) and §3.6.3 (RS256 JWT verified with Auth's public key).
// "ICD" and bare § references here are to the Checkout/Order Service ICD
// v1.2 (docs/icd/checkout-order-service.md) unless another ICD is named.

import { createHash } from 'node:crypto';

import jwt from 'jsonwebtoken';
import type { Request } from 'express';

import { bearerToken } from '@ecommerce/shared';

import { unauthorized } from './errors.ts';

/** The guest cart credential issued by the Cart Service (Cart Service ICD §4). */
export const SESSION_TOKEN_HEADER = 'X-Cart-Session-Token';

/** The `iss` claim on every access token the Auth Service issues. */
export const AUTH_ISSUER = 'freshcart-auth-service';

/**
 * How access tokens are verified (ICD v1.2 §5.4, per Auth Service ICD §4.3):
 * with `jwtPublicKey` (JWT_PUBLIC_KEY), tokens must be RS256, unexpired, and
 * have token_type "access". With neither key nor secret, every bearer token
 * is rejected.
 * ICD v1.2 gap: when JWT_PUBLIC_KEY is unset, HS256 tokens signed with
 * `jwtSecret` are accepted to match the Cart Service's development setup.
 */
export interface TokenConfig {
  jwtPublicKey?: string;
  jwtSecret?: string;
}

/** Who a request is acting for (ICD v1.2 §4.1, Identification and Trust Model). */
export type Identity =
  | {
      kind: 'user';
      userId: string;
      /** The token's `email` claim, used for the confirmation email when present. */
      email: string | undefined;
      /** Forwarded to the Auth Service for the saved-address lookup (AUTH-INT-01). */
      accessToken: string;
    }
  | {
      kind: 'guest';
      /** SHA-256 of the session token, as the Cart Service stores it. */
      sessionTokenHash: string;
    };

/**
 * ICD v1.2 §4.1: identifies the caller. A bearer access token means a
 * registered user (all of CHK-EXT-01 to 08); failing that, and only where
 * `allowGuest` (CHK-EXT-01 to 05, guest checkout FR-3.7), an
 * X-Cart-Session-Token means a guest. Anything else is 401 UNAUTHORIZED.
 * A request with both headers is treated as authenticated.
 * ICD v1.2 gap: v1.2 forwards both headers to CART-INT-01 so the Cart Service
 * can merge the guest cart into the user's cart. Here the guest token is
 * simply ignored.
 */
export function identify(req: Request, tokens: TokenConfig, { allowGuest }: { allowGuest: boolean }): Identity {
  const token = bearerToken(req);
  if (token !== undefined) return { kind: 'user', ...verifyAccessToken(token, tokens), accessToken: token };

  if (allowGuest) {
    const sessionToken = req.get(SESSION_TOKEN_HEADER);
    if (sessionToken) return { kind: 'guest', sessionTokenHash: hashSessionToken(sessionToken) };
  }
  throw unauthorized();
}

/**
 * §5.4 JWT verification: checks the signature, exp, and token_type = "access",
 * and returns sub (for ownership checks, §9.3) and email (copied into
 * orders.contact_email, §5.8). Any failure is 401 UNAUTHORIZED. A refresh
 * token is rejected even though it is signed with the same key.
 */
export function verifyAccessToken(token: string, tokens: TokenConfig): { userId: string; email: string | undefined } {
  let payload: string | jwt.JwtPayload;
  try {
    if (tokens.jwtPublicKey) {
      payload = jwt.verify(token, tokens.jwtPublicKey, { algorithms: ['RS256'], issuer: AUTH_ISSUER });
    } else if (tokens.jwtSecret) {
      payload = jwt.verify(token, tokens.jwtSecret, { algorithms: ['HS256'] });
    } else {
      throw unauthorized('Access token is invalid or expired.');
    }
  } catch {
    throw unauthorized('Access token is invalid or expired.');
  }

  if (typeof payload !== 'object' || typeof payload.sub !== 'string' || payload.sub === '') {
    throw unauthorized('Access token is invalid or expired.');
  }
  // The Auth Service always sets token_type; the HS256 development tokens may not.
  const tokenType: unknown = payload.token_type;
  if (tokenType !== 'access' && (tokens.jwtPublicKey || tokenType !== undefined)) {
    throw unauthorized('Access token is invalid or expired.');
  }
  return { userId: payload.sub, email: typeof payload.email === 'string' ? payload.email : undefined };
}

/** Same hash the Cart Service stores (Cart Service ICD §4), so both find the same cart. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The caller identity that §9.6 scopes each Idempotency-Key to. */
export function identityKey(identity: Identity): string {
  return identity.kind === 'user' ? `user:${identity.userId}` : `guest:${identity.sessionTokenHash}`;
}
