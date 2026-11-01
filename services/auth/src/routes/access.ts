import type { RequestHandler, Response } from 'express';

import { accessToken, requireAccessToken as sharedRequireAccessToken } from '@ecommerce/shared';
import type { AccessTokenClaims, AccessTokenErrorMapper } from '@ecommerce/shared';

import { tokenExpired, tokenInvalid, unauthorized } from '../errors.ts';

// Bearer access-token check for the Auth Service routes (SDD v1.2 §4.5.2,
// §5.4; Auth Service ICD v1.2 §4.3, Table 6-1, docs/icd/auth-service.md).
// FR-1.8: protected endpoints require a valid access token.

/**
 * SDD §5.4 / Auth ICD Table 6-1: the Auth Service tells the causes apart --
 * 401 UNAUTHORIZED for no access token, TOKEN_INVALID for a malformed, wrongly
 * signed, or non-access token, TOKEN_EXPIRED for an expired one.
 */
const accessTokenError: AccessTokenErrorMapper = (err) => {
  if (err.reason === 'missing') return unauthorized();
  return err.reason === 'expired' ? tokenExpired() : tokenInvalid();
};

/**
 * Rejects the request unless it carries a valid access token, verified by
 * the shared verifier (SDD §4.5.2) with the codes of SDD §5.4.
 */
export function requireAccessToken(publicKey: string): RequestHandler {
  return sharedRequireAccessToken(publicKey, accessTokenError);
}

/** The verified access token's claims, set by the requireAccessToken middleware. */
export function authClaims(res: Response): AccessTokenClaims {
  const context = accessToken(res);
  if (!context) throw unauthorized();
  return context.claims;
}
