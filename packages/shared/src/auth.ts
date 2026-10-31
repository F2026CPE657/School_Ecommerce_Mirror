import jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';

import { ApiError } from './errors.ts';

/** How long a service token signed by signServiceToken is valid. */
export const SERVICE_TOKEN_TTL_SECONDS = 60;

/**
 * The header a service token travels in. It has its own header, not
 * Authorization, so a call made on a customer's behalf can carry both the
 * calling service's identity and the customer's access token (AUTH-INT-01).
 */
export const SERVICE_TOKEN_HEADER = 'X-Service-Token';

/** The `iss` claim on every access token the Auth Service issues. */
export const AUTH_ISSUER = 'freshcart-auth-service';

/**
 * The bearer token in the Authorization header; undefined when there's no
 * header. Throws 401 if the header is there but isn't `Bearer <token>`.
 */
export function bearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (header === undefined) return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match?.[1]) throw unauthorized('Authorization header must be "Bearer <token>"');
  return match[1];
}

/** The `sub` of a valid HS256 token signed with `secret`. Throws 401 otherwise. */
export function verifyToken(token: string, secret: string | undefined): string {
  if (!secret) throw unauthorized('Access token is invalid or expired');
  try {
    const payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
    if (typeof payload === 'object' && typeof payload.sub === 'string' && payload.sub !== '') {
      return payload.sub;
    }
  } catch {
    // Falls through to the 401 below.
  }
  throw unauthorized('Access token is invalid or expired');
}

/**
 * How a service verifies customers' access tokens. With `jwtPublicKey`
 * (JWT_PUBLIC_KEY, the Auth Service's public key), tokens must be the Auth
 * Service's: RS256, its issuer, unexpired, and token_type "access". Without
 * one, HS256 tokens signed with `jwtSecret` (JWT_SECRET) are accepted, for
 * development and unit tests. With neither, every token is rejected.
 */
export interface AccessTokenKeys {
  jwtPublicKey?: string | undefined;
  jwtSecret?: string | undefined;
}

/**
 * Verifies a customer's access token and returns who it's for: `sub`, and
 * the `email` claim when present. Any failure is 401 UNAUTHORIZED. A refresh
 * token is rejected even though the Auth Service signs it with the same key.
 */
export function verifyAccessToken(token: string, keys: AccessTokenKeys): { userId: string; email: string | undefined } {
  const invalid = () => unauthorized('Access token is invalid or expired.');
  let payload: string | jwt.JwtPayload;
  try {
    if (keys.jwtPublicKey) {
      payload = jwt.verify(token, keys.jwtPublicKey, { algorithms: ['RS256'], issuer: AUTH_ISSUER });
    } else if (keys.jwtSecret) {
      payload = jwt.verify(token, keys.jwtSecret, { algorithms: ['HS256'] });
    } else {
      throw invalid();
    }
  } catch {
    throw invalid();
  }

  if (typeof payload !== 'object' || typeof payload.sub !== 'string' || payload.sub === '') throw invalid();
  // The Auth Service always sets token_type; the HS256 development tokens may not.
  const tokenType: unknown = payload.token_type;
  if (tokenType !== 'access' && (keys.jwtPublicKey || tokenType !== undefined)) throw invalid();
  return { userId: payload.sub, email: typeof payload.email === 'string' ? payload.email : undefined };
}

/**
 * The calling service's name, from a service token signed with `secret` whose
 * `sub` is one of `callers`. The token is read from X-Service-Token, or, if
 * that's absent, from `Authorization: Bearer` (how the Cart and Product
 * Search ICDs specify it). Throws 401 otherwise; an unset secret rejects
 * every caller.
 */
export function verifyServiceCaller(req: Request, secret: string | undefined, callers: readonly string[]): string {
  const token = req.get(SERVICE_TOKEN_HEADER) ?? bearerToken(req);
  if (token === undefined) throw unauthorized('A service access token is required');
  const caller = verifyToken(token, secret);
  if (!callers.includes(caller)) throw unauthorized(`Service "${caller}" may not call this interface`);
  return caller;
}

/**
 * Middleware for a service-to-service interface: requires a token signed with
 * `secret` whose `sub` is one of `callers` (see verifyServiceCaller).
 */
export function requireServiceToken(secret: string | undefined, callers: readonly string[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    verifyServiceCaller(req, secret, callers);
    next();
  };
}

/** A short-lived token identifying this service (`caller`) to another one. */
export function signServiceToken(secret: string, caller: string): string {
  return jwt.sign({ sub: caller }, secret, { algorithm: 'HS256', expiresIn: SERVICE_TOKEN_TTL_SECONDS });
}

function unauthorized(message: string): ApiError {
  return new ApiError(401, 'UNAUTHORIZED', message);
}
