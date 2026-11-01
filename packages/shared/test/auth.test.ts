import { createHmac } from 'node:crypto';

import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import {
  AccessTokenError,
  accessToken,
  internalHeaders,
  optionalAccessToken,
  requireAccessToken,
  requireInternalKey,
  verifyAccessToken,
} from '../src/auth.ts';
import type { AccessTokenErrorMapper } from '../src/auth.ts';
import { errorHandler } from '../src/errors.ts';
import { generateTestKeyPair, signTestAccessToken, testKeys } from '../src/testing.ts';

// The shared RS256 verifier, its middleware, and the X-Internal-Key check
// (SDD v1.2 §4.5.2, §5.4). Covers STP v1.1 §13.5 TC-INT-005 and TC-INT-008
// (partial; see docs/stp.md).

const { publicKey } = testKeys;
const USER_ID = '6f1c2b9e-3d4a-4f5b-8c7d-9e0f1a2b3c4d';
const b64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);

function failureOf(fn: () => unknown): AccessTokenError {
  try {
    fn();
  } catch (err) {
    if (err instanceof AccessTokenError) return err;
    throw err;
  }
  throw new Error('expected an AccessTokenError');
}

// STP TC-INT-005 (SRS §3.1.3 JWT Library): Verify each service verifies tokens
// locally with the shared RS256 verifier and the Auth public key, without
// calling Auth, and rejects bad signatures, expired tokens, a foreign signing
// key, a non-RS256 or wrong-issuer token, and a refresh token used as an
// access token, with the 401 codes of SDD §5.4. (partial: the shared verifier
// itself; each service's use of it is tested in that service)
describe('verifyAccessToken', () => {
  it("returns the token's subject, email, and email-verified claims", () => {
    const token = signTestAccessToken(USER_ID, { claims: { email: 'a@example.com', email_verified: false } });

    expect(verifyAccessToken(token, publicKey)).toEqual({ sub: USER_ID, email: 'a@example.com', emailVerified: false });
  });

  it('reports an expired token as expired', () => {
    const token = signTestAccessToken('user-1', { expiresInSeconds: -60 });

    expect(failureOf(() => verifyAccessToken(token, publicKey)).reason).toBe('expired');
  });

  it.each([
    ['malformed', () => 'not.a.jwt'],
    ['signed with a foreign key', () => signTestAccessToken('user-1', { privateKey: generateTestKeyPair().privateKey })],
    ['from another issuer', () => signTestAccessToken('user-1', { claims: { iss: 'someone-else' } })],
    ['a refresh token', () => signTestAccessToken('user-1', { claims: { token_type: 'refresh' } })],
    ['without token_type', () => signTestAccessToken('user-1', { claims: { token_type: undefined } })],
    ['without exp', () => signTestAccessToken('user-1', { claims: { exp: undefined } })],
    ['without a subject', () => signTestAccessToken('', {})],
    ['with a subject that is not a UUID', () => signTestAccessToken('user-1', {})],
    ['without an email claim', () => signTestAccessToken('user-1', { claims: { email: undefined } })],
    ['without an email_verified claim', () => signTestAccessToken('user-1', { claims: { email_verified: undefined } })],
    [
      'unsigned (alg "none")',
      () => `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ sub: 'u', token_type: 'access', exp: now() + 60 })}.`,
    ],
    [
      'HS256 "signed" with the public key (algorithm confusion)',
      () => {
        const header = b64url({ alg: 'HS256', typ: 'JWT' });
        const payload = b64url({
          sub: 'u',
          email: 'u@example.com',
          email_verified: true,
          token_type: 'access',
          iss: 'freshcart-auth-service',
          exp: now() + 60,
        });
        return `${header}.${payload}.${createHmac('sha256', publicKey).update(`${header}.${payload}`).digest('base64url')}`;
      },
    ],
    ['HS256 with a shared secret', () => jwt.sign({ sub: 'u', token_type: 'access', email: 'e', email_verified: true }, 'secret')],
  ])('reports a token that is %s as invalid', (_what, token) => {
    expect(failureOf(() => verifyAccessToken(token(), publicKey)).reason).toBe('invalid');
  });
});

function appWith(middleware: express.RequestHandler) {
  return express()
    .get('/', middleware, (_req, res) => {
      res.json(accessToken(res) ?? null);
    })
    .use(errorHandler);
}

// STP TC-INT-005 (SRS §3.1.3 JWT Library), as above. (partial: the shared
// middleware maps every failure to 401 UNAUTHORIZED for Cart and Checkout,
// and lets Auth map missing / invalid / expired to its own codes)
describe('requireAccessToken / optionalAccessToken', () => {
  it('passes the verified token to the route', async () => {
    const token = signTestAccessToken(USER_ID);

    const res = await request(appWith(requireAccessToken(publicKey))).get('/').set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ token, claims: { sub: USER_ID, email: `${USER_ID}@example.com`, emailVerified: true } });
  });

  it.each([
    ['no Authorization header', undefined],
    ['a Basic credential', 'Basic dXNlcjpwYXNz'],
    ['a malformed token', 'Bearer not-a-jwt'],
    ['an expired token', `Bearer ${signTestAccessToken('user-1', { expiresInSeconds: -60 })}`],
  ])('answers %s with 401 UNAUTHORIZED by default', async (_what, header) => {
    const req = request(appWith(requireAccessToken(publicKey))).get('/');
    if (header) req.set('Authorization', header);

    const res = await req;

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it.each([
    ['missing', undefined],
    ['missing', 'Basic dXNlcjpwYXNz'],
    ['invalid', 'Bearer not-a-jwt'],
    ['expired', `Bearer ${signTestAccessToken('user-1', { expiresInSeconds: -60 })}`],
  ])('tells a custom error mapper the token is %s', async (reason, header) => {
    const seen: string[] = [];
    const toError: AccessTokenErrorMapper = (err) => {
      seen.push(err.reason);
      return Object.assign(new Error(err.reason), { status: 418 });
    };
    const app = express()
      .get('/', requireAccessToken(publicKey, toError), (_req, res) => {
        res.send('ok');
      })
      .use((err: Error & { status: number }, _req: Request, res: Response, _next: NextFunction) => {
        res.status(err.status).send(err.message);
      });
    const req = request(app).get('/');
    if (header) req.set('Authorization', header);

    const res = await req;

    expect(res.status).toBe(418);
    expect(seen).toEqual([reason]);
  });

  it('lets a request without a token through anonymously when optional', async () => {
    const res = await request(appWith(optionalAccessToken(publicKey))).get('/');

    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });

  it('still rejects a bad token when optional', async () => {
    const res = await request(appWith(optionalAccessToken(publicKey))).get('/').set('Authorization', 'Bearer not-a-jwt');

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});

// STP TC-INT-008 (SRS §3.1.4, §3.6.3): Verify internal endpoints ... reject a
// missing or wrong X-Internal-Key header with 401 UNAUTHORIZED. (partial: the
// shared middleware every internal route uses; each route is tested in its
// service)
describe('requireInternalKey', () => {
  const KEY = 'the-internal-key';
  const app = (key: string | undefined) =>
    express()
      .get('/internal', requireInternalKey(key), (_req, res) => {
        res.send('ok');
      })
      .use(errorHandler);

  it('lets a request with the right key through', async () => {
    const res = await request(app(KEY)).get('/internal').set('X-Internal-Key', KEY);

    expect(res.status).toBe(200);
  });

  it.each([
    ['no key', undefined],
    ['a wrong key', 'not-the-key'],
    ['a key that is a prefix of the right one', KEY.slice(0, 5)],
    ['an empty key', ''],
  ])('answers %s with 401 UNAUTHORIZED', async (_what, key) => {
    const req = request(app(KEY)).get('/internal');
    if (key !== undefined) req.set('X-Internal-Key', key);

    const res = await req;

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects every request when no key is configured', async () => {
    for (const configured of [undefined, '']) {
      const res = await request(app(configured)).get('/internal').set('X-Internal-Key', '');

      expect(res.status).toBe(401);
    }
  });
});

// Builds the headers internal callers send. Not an STP v1.1 test case.
describe('internalHeaders', () => {
  it('sends just the key by default (PCAT-INT-01, CHK-INT-01)', () => {
    expect(internalHeaders('k')).toEqual({ 'X-Internal-Key': 'k' });
  });

  it('forwards the customer credentials when given (AUTH-INT-01, CART-INT-01)', () => {
    expect(internalHeaders('k', { accessToken: 'tok', cartSessionToken: 'sess' })).toEqual({
      'X-Internal-Key': 'k',
      Authorization: 'Bearer tok',
      'X-Cart-Session-Token': 'sess',
    });
  });
});
