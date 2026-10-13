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
 * How access tokens are verified. With `jwtPublicKey`, tokens must be RS256
 * tokens from the Auth Service (Auth Service ICD §4.3); otherwise HS256 with
 * `jwtSecret`, matching the Cart Service's development setup. With neither,
 * every bearer token is rejected.
 */
export interface TokenConfig {
  jwtPublicKey?: string;
  jwtSecret?: string;
}

/** Who a request is acting for (ICD §4.1). */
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
 * ICD §4.1: identifies the caller. A bearer access token means a registered
 * user; failing that, and only where `allowGuest`, an X-Cart-Session-Token
 * means a guest. If both are sent the request is treated as authenticated and
 * the guest token is ignored. Anything else is 401.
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
 * Verifies an access token's signature and expiry and returns its subject.
 * Only access tokens are accepted: a refresh token is rejected even though it
 * is signed with the same key.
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

/** Same hash as the Cart Service, so the two services find the same cart. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A stable key for "who made this request", used to scope idempotency keys. */
export function identityKey(identity: Identity): string {
  return identity.kind === 'user' ? `user:${identity.userId}` : `guest:${identity.sessionTokenHash}`;
}
