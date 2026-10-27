import jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';

import { ApiError } from './errors.ts';

// Bearer-token parsing and HS256 service-to-service tokens shared by the
// services. No SRS functional requirement (security, SRS §3.6.3 in
// docs/srs.md). Note: v1.2 §3.6.3 has internal routes authenticated by a
// shared internal API key (X-Internal-Key), not by JWTs.

/** How long a service token signed by signServiceToken is valid. */
export const SERVICE_TOKEN_TTL_SECONDS = 60;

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
 * Middleware for a service-to-service interface: requires a token signed with
 * `secret` whose `sub` is one of `callers`. An unset secret rejects everything.
 */
export function requireServiceToken(secret: string | undefined, callers: readonly string[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = bearerToken(req);
    if (token === undefined) throw unauthorized('A service access token is required');
    const caller = verifyToken(token, secret);
    if (!callers.includes(caller)) throw unauthorized(`Service "${caller}" may not call this interface`);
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
