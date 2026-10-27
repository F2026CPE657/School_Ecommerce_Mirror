import jwt from 'jsonwebtoken';

import { ApiError, verifyToken } from '@ecommerce/shared';

export interface AuthConfig {
  /**
   * The Auth Service's PEM-encoded RSA public key. When set, client access
   * tokens must be RS256 tokens issued by the Auth Service, and jwtSecret is
   * ignored.
   */
  jwtPublicKey?: string;
  /**
   * HS256 secret for client access tokens, for development when there's no
   * Auth Service key pair. With neither this nor jwtPublicKey, every
   * Authorization header on /cart/* is rejected; guests still work.
   */
  jwtSecret?: string;
  /**
   * HS256 secret for service-to-service tokens (ICD §5.4, §9.4), both those
   * Checkout sends to /internal/* and those this service sends to Product
   * Search. Unset: every /internal/* request is rejected.
   */
  serviceJwtSecret?: string;
}

/** The `sub` of the only service allowed to call /internal/* (ICD §5.4). */
export const INTERNAL_CALLERS: readonly string[] = ['checkout'];

/** The `iss` claim on every access token the Auth Service issues. */
export const AUTH_ISSUER = 'freshcart-auth-service';

/**
 * The user ID (`sub`) of a valid client access token. With jwtPublicKey, the
 * token must be RS256, from the Auth Service, unexpired, and have token_type
 * "access" (so a refresh token is rejected even though it's signed with the
 * same key). Otherwise it must be HS256 signed with jwtSecret. Throws 401.
 */
export function verifyAccessToken(token: string, auth: AuthConfig): string {
  if (!auth.jwtPublicKey) return verifyToken(token, auth.jwtSecret);
  try {
    const payload = jwt.verify(token, auth.jwtPublicKey, { algorithms: ['RS256'], issuer: AUTH_ISSUER });
    if (
      typeof payload === 'object' &&
      typeof payload.sub === 'string' &&
      payload.sub !== '' &&
      payload.token_type === 'access'
    ) {
      return payload.sub;
    }
  } catch {
    // Falls through to the 401 below.
  }
  throw new ApiError(401, 'UNAUTHORIZED', 'Access token is invalid or expired');
}
