import { createHash, timingSafeEqual } from 'node:crypto';

import jwt from 'jsonwebtoken';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { ApiError } from './errors.ts';

// The shared JWT verifier and internal-route credential checks (SDD v1.2
// §4.5.2, §5.4; Auth ICD v1.2 §4.3). Auth is the only service that signs
// tokens (RS256, private key); every service that accepts access tokens
// verifies them here with the public key (JWT_PUBLIC_KEY), with no call back
// to Auth. Internal routes check the shared X-Internal-Key (INTERNAL_API_KEY).
// No SRS functional requirement (security, SRS v1.2 §3.1.3 JWT Library,
// §3.6.3, docs/srs.md).

/** The `iss` claim of every token the Auth Service issues (Auth ICD Table 5-1). */
export const ACCESS_TOKEN_ISSUER = 'freshcart-auth-service';

/** What a valid access token says about its holder (Auth ICD Table 5-1). */
export interface AccessTokenClaims {
  /** The user's id. */
  sub: string;
  email: string;
  emailVerified: boolean;
}

/** A verified access token and the raw token, which some callers forward (AUTH-INT-01, CART-INT-01). */
export interface AccessTokenContext {
  token: string;
  claims: AccessTokenClaims;
}

/**
 * Why an access token was rejected, so each service can answer with the codes
 * of SDD §5.4: no token at all (or an Authorization header that isn't a bearer
 * credential), a token that is malformed / wrongly signed / not an access
 * token, or one whose exp has passed.
 */
export type AccessTokenFailure = 'missing' | 'invalid' | 'expired';

/** Thrown by the verifier; turned into a response by the middleware's error mapper. */
export class AccessTokenError extends Error {
  readonly reason: AccessTokenFailure;

  constructor(reason: AccessTokenFailure, message: string) {
    super(message);
    this.name = 'AccessTokenError';
    this.reason = reason;
  }
}

/**
 * Verifies an access token issued by the Auth Service: RS256 only (so "alg:
 * none" and HS256-with-the-public-key tokens are rejected), an exp claim that
 * has not passed, iss = freshcart-auth-service, token_type = "access", and the
 * Table 5-1 claims sub (the user's UUID), email, and email_verified. Throws
 * AccessTokenError
 * ('expired' or 'invalid').
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function verifyAccessToken(token: string, publicKey: string): AccessTokenClaims {
  let payload: string | jwt.JwtPayload;
  try {
    payload = jwt.verify(token, publicKey, { algorithms: ['RS256'], issuer: ACCESS_TOKEN_ISSUER });
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) throw new AccessTokenError('expired', 'The access token has expired.');
    throw invalidToken();
  }
  if (
    typeof payload !== 'object' ||
    typeof payload.exp !== 'number' ||
    payload.token_type !== 'access' ||
    typeof payload.sub !== 'string' ||
    !UUID_PATTERN.test(payload.sub) ||
    typeof payload.email !== 'string' ||
    typeof payload.email_verified !== 'boolean'
  ) {
    throw invalidToken();
  }
  return { sub: payload.sub, email: payload.email, emailVerified: payload.email_verified };
}

/**
 * The bearer token in the Authorization header, or undefined when there's no
 * header. Throws AccessTokenError('missing') if the header is there but isn't
 * `Bearer <token>` (no credential was presented).
 */
export function bearerToken(req: Request): string | undefined {
  const header = req.get('authorization');
  if (header === undefined) return undefined;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!match?.[1]) throw missingToken('The Authorization header must be "Bearer <token>".');
  return match[1];
}

/**
 * Verifies the request's bearer token. With `required`, a request without one
 * throws AccessTokenError('missing'); otherwise it yields undefined (an
 * anonymous request, e.g. a guest cart).
 */
export function authenticate(req: Request, publicKey: string, options: { required: true }): AccessTokenContext;
export function authenticate(req: Request, publicKey: string, options?: { required?: boolean }): AccessTokenContext | undefined;
export function authenticate(
  req: Request,
  publicKey: string,
  { required = false }: { required?: boolean } = {},
): AccessTokenContext | undefined {
  const token = bearerToken(req);
  if (token === undefined) {
    if (required) throw missingToken('A bearer access token is required.');
    return undefined;
  }
  return { token, claims: verifyAccessToken(token, publicKey) };
}

/** Turns an AccessTokenError into the error the service responds with. */
export type AccessTokenErrorMapper = (err: AccessTokenError) => Error;

/**
 * SDD §5.4 for every service except Auth: any missing, invalid, or expired
 * access token is 401 UNAUTHORIZED, without saying which.
 */
export const unauthorizedOnAnyFailure: AccessTokenErrorMapper = () =>
  new ApiError('UNAUTHORIZED', 'A valid bearer access token is required.');

/**
 * Like `authenticate`, but rethrows an AccessTokenError as `toError(err)`
 * (default: 401 UNAUTHORIZED for every failure).
 */
export function authenticateOrThrow(
  req: Request,
  publicKey: string,
  options: { required: true; toError?: AccessTokenErrorMapper },
): AccessTokenContext;
export function authenticateOrThrow(
  req: Request,
  publicKey: string,
  options?: { required?: boolean; toError?: AccessTokenErrorMapper },
): AccessTokenContext | undefined;
export function authenticateOrThrow(
  req: Request,
  publicKey: string,
  { required = false, toError = unauthorizedOnAnyFailure }: { required?: boolean; toError?: AccessTokenErrorMapper } = {},
): AccessTokenContext | undefined {
  try {
    return authenticate(req, publicKey, { required });
  } catch (err) {
    if (err instanceof AccessTokenError) throw toError(err);
    throw err;
  }
}

/**
 * Middleware: rejects the request unless it carries a valid access token, and
 * stores it for `accessToken(res)`. `toError` picks the response (default:
 * 401 UNAUTHORIZED for every failure; Auth maps to its own codes).
 */
export function requireAccessToken(publicKey: string, toError: AccessTokenErrorMapper = unauthorizedOnAnyFailure): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.locals.accessToken = authenticateOrThrow(req, publicKey, { required: true, toError });
    next();
  };
}

/**
 * Middleware: a request without an Authorization header proceeds anonymously
 * (`accessToken(res)` is undefined); one with a token must carry a valid one.
 */
export function optionalAccessToken(publicKey: string, toError: AccessTokenErrorMapper = unauthorizedOnAnyFailure): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.locals.accessToken = authenticateOrThrow(req, publicKey, { toError });
    next();
  };
}

/** The token verified by requireAccessToken / optionalAccessToken, if any. */
export function accessToken(res: Response): AccessTokenContext | undefined {
  return res.locals.accessToken as AccessTokenContext | undefined;
}

// --- Internal routes (X-Internal-Key) ----------------------------------------

/** The header every internal call carries (SDD §4.5.2). */
export const INTERNAL_KEY_HEADER = 'X-Internal-Key';

/** The guest cart credential (Cart ICD §4), forwarded to CART-INT-01. */
export const CART_SESSION_TOKEN_HEADER = 'X-Cart-Session-Token';

/**
 * Middleware for internal routes: requires X-Internal-Key to equal
 * `expectedKey` (constant-time comparison), else 401 UNAUTHORIZED. An unset
 * or empty `expectedKey` rejects every request.
 */
export function requireInternalKey(expectedKey: string | undefined): RequestHandler {
  // Hashing both sides gives equal-length buffers, so timingSafeEqual never
  // throws and the comparison time doesn't depend on the presented key.
  const expected = expectedKey ? digest(expectedKey) : undefined;
  return (req: Request, _res: Response, next: NextFunction): void => {
    const presented = req.get(INTERNAL_KEY_HEADER);
    if (!expected || !presented || !timingSafeEqual(digest(presented), expected)) {
      throw new ApiError('UNAUTHORIZED', 'A valid X-Internal-Key header is required.');
    }
    next();
  };
}

/** The customer credentials an internal call forwards (only to AUTH-INT-01 and CART-INT-01). */
export interface ForwardedCredentials {
  /** The customer's raw bearer access token (without "Bearer "). */
  accessToken?: string;
  /** The guest's X-Cart-Session-Token. */
  cartSessionToken?: string;
}

/** Headers for an internal call: X-Internal-Key plus any forwarded customer credentials. */
export function internalHeaders(key: string, forwarded: ForwardedCredentials = {}): Record<string, string> {
  const headers: Record<string, string> = { [INTERNAL_KEY_HEADER]: key };
  if (forwarded.accessToken) headers.Authorization = `Bearer ${forwarded.accessToken}`;
  if (forwarded.cartSessionToken) headers[CART_SESSION_TOKEN_HEADER] = forwarded.cartSessionToken;
  return headers;
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function invalidToken(): AccessTokenError {
  return new AccessTokenError('invalid', 'The access token is invalid.');
}

function missingToken(message: string): AccessTokenError {
  return new AccessTokenError('missing', message);
}
