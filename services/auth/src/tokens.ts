import { createHash, randomBytes, randomUUID } from 'node:crypto';

import jwt from 'jsonwebtoken';
import type { JwtPayload } from 'jsonwebtoken';

import { ACCESS_TOKEN_ISSUER } from '@ecommerce/shared';

import type { AuthConfig } from './config.ts';
import { tokenExpired, tokenInvalid } from './errors.ts';

// Token issuing for the Auth Service: RS256 JWTs (Auth Service ICD v1.2 §4.3,
// Tables 5-1 and 5-2, docs/icd/auth-service.md) and the opaque single-use
// tokens of email verification and password reset.
// FR-1.8, FR-1.10: signed access token with a configurable lifetime.
// FR-1.9, FR-1.11: refresh token with its own, longer lifetime.
// FR-1.6, FR-1.18: time-limited, single-use email tokens (stored hashed).
//
// Access tokens are verified by the shared verifier in packages/shared (SDD
// §4.5.2), as every other service does; only refresh tokens, which no other
// service sees, are verified here.

/** Fixed `iss` claim on every token this service issues (Auth ICD Table 5-1). */
export const ISSUER = ACCESS_TOKEN_ISSUER;

export interface RefreshClaims extends JwtPayload {
  sub: string;
  token_type: 'refresh';
  jti: string;
  iat: number;
  exp: number;
}

// FR-1.8: signed (RS256) JWT access token.
// FR-1.10: limited, configurable lifetime.
export function signAccessToken(
  config: Pick<AuthConfig, 'privateKey' | 'accessTokenTtlSeconds'>,
  user: { id: string; email: string; email_verified: boolean },
): string {
  return jwt.sign({ email: user.email, email_verified: user.email_verified, token_type: 'access' }, config.privateKey, {
    algorithm: 'RS256',
    expiresIn: config.accessTokenTtlSeconds,
    issuer: ISSUER,
    subject: user.id,
    jwtid: randomUUID(),
  });
}

// FR-1.9: refresh token issued at authentication.
// FR-1.11: its own, longer configurable lifetime.
/**
 * Signs a refresh token. The caller records its jti, iat, and exp so it can be
 * revoked (Auth ICD §4.2 refresh_tokens).
 */
export function signRefreshToken(
  config: Pick<AuthConfig, 'privateKey' | 'refreshTokenTtlSeconds'>,
  userId: string,
): { token: string; jti: string; iat: number; exp: number } {
  const jti = randomUUID();
  const token = jwt.sign({ token_type: 'refresh' }, config.privateKey, {
    algorithm: 'RS256',
    expiresIn: config.refreshTokenTtlSeconds,
    issuer: ISSUER,
    subject: userId,
    jwtid: jti,
  });
  const { iat, exp } = jwt.decode(token) as RefreshClaims;
  return { token, jti, iat, exp };
}

/**
 * Verifies a refresh token this service issued: signature (RS256 only, so an
 * "alg: none" or HS256-with-the-public-key token is rejected), issuer, expiry,
 * and token_type "refresh". Throws TOKEN_EXPIRED or TOKEN_INVALID.
 */
export function verifyRefreshToken(
  token: string,
  publicKey: string,
  { ignoreExpiration = false }: { ignoreExpiration?: boolean } = {},
): RefreshClaims {
  let payload: string | JwtPayload;
  try {
    payload = jwt.verify(token, publicKey, { algorithms: ['RS256'], issuer: ISSUER, ignoreExpiration });
  } catch (err) {
    throw err instanceof jwt.TokenExpiredError ? tokenExpired() : tokenInvalid();
  }
  if (
    typeof payload === 'string' ||
    payload.token_type !== 'refresh' ||
    typeof payload.sub !== 'string' ||
    typeof payload.jti !== 'string'
  ) {
    throw tokenInvalid();
  }
  return payload as RefreshClaims;
}

// --- Opaque single-use tokens (email verification, password reset) -----------

/** A token to email, and the hash of it to store (so a DB leak exposes no usable links). */
export function newOpaqueToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashOpaqueToken(token) };
}

export function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
