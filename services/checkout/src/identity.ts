import { createHash } from 'node:crypto';

import type { Request } from 'express';

import { bearerToken, verifyAccessToken as verifySharedAccessToken } from '@ecommerce/shared';
import type { AccessTokenKeys } from '@ecommerce/shared';

import { unauthorized } from './errors.ts';

/** The guest cart credential issued by the Cart Service (Cart Service ICD §4). */
export const SESSION_TOKEN_HEADER = 'X-Cart-Session-Token';

/** The `iss` claim on every access token the Auth Service issues. */
export { AUTH_ISSUER } from '@ecommerce/shared';

/**
 * How access tokens are verified (ICD v1.2 §5.4, per Auth Service ICD §4.3):
 * with `jwtPublicKey` (JWT_PUBLIC_KEY), tokens must be RS256, unexpired, and
 * have token_type "access". With neither key nor secret, every bearer token
 * is rejected.
 * ICD v1.2 gap: when JWT_PUBLIC_KEY is unset, HS256 tokens signed with
 * `jwtSecret` are accepted to match the Cart Service's development setup.
 */
export type TokenConfig = AccessTokenKeys;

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
 * token is rejected even though it is signed with the same key. Shared with
 * the Cart Service, so a token one accepts the other does too.
 */
export function verifyAccessToken(token: string, tokens: TokenConfig): { userId: string; email: string | undefined } {
  return verifySharedAccessToken(token, tokens);
}

/** Same hash the Cart Service stores (Cart Service ICD §4), so both find the same cart. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The caller identity that §9.6 scopes each Idempotency-Key to. */
export function identityKey(identity: Identity): string {
  return identity.kind === 'user' ? `user:${identity.userId}` : `guest:${identity.sessionTokenHash}`;
}
