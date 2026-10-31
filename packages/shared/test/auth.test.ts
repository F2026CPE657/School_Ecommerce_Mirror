import { generateKeyPairSync } from 'node:crypto';

import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import {
  AUTH_ISSUER,
  SERVICE_TOKEN_HEADER,
  requireServiceToken,
  signServiceToken,
  verifyAccessToken,
  verifyToken,
} from '../src/auth.ts';
import { errorHandler } from '../src/errors.ts';

const SECRET = 'test-secret';

function app(secret: string | undefined) {
  return express()
    .get('/internal', requireServiceToken(secret, ['cart']), (_req, res) => {
      res.send('ok');
    })
    .use(errorHandler);
}

describe('requireServiceToken', () => {
  it('lets an allowed caller through', async () => {
    const res = await request(app(SECRET)).get('/internal').set('Authorization', `Bearer ${signServiceToken(SECRET, 'cart')}`);

    expect(res.status).toBe(200);
  });

  it.each([
    ['no token', undefined],
    ['a header that is not a bearer token', 'Basic dXNlcjpwYXNz'],
    ['a malformed token', 'Bearer not-a-jwt'],
    ['a caller that is not allowed', `Bearer ${signServiceToken(SECRET, 'gateway')}`],
    ['a wrongly signed token', `Bearer ${signServiceToken('not-the-secret', 'cart')}`],
    ['an expired token', `Bearer ${jwt.sign({ sub: 'cart', exp: 1 }, SECRET)}`],
  ])('answers %s with 401', async (_what, header) => {
    const req = request(app(SECRET)).get('/internal');
    if (header) req.set('Authorization', header);

    const res = await req;

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('accepts the token in X-Service-Token, leaving Authorization free for a customer token', async () => {
    const res = await request(app(SECRET))
      .get('/internal')
      .set(SERVICE_TOKEN_HEADER, signServiceToken(SECRET, 'cart'))
      .set('Authorization', 'Bearer some-customer-token');

    expect(res.status).toBe(200);
  });

  it('does not fall back to Authorization when X-Service-Token is present but wrong', async () => {
    const res = await request(app(SECRET))
      .get('/internal')
      .set(SERVICE_TOKEN_HEADER, signServiceToken(SECRET, 'gateway'))
      .set('Authorization', `Bearer ${signServiceToken(SECRET, 'cart')}`);

    expect(res.status).toBe(401);
  });

  it('rejects every token when no secret is configured', async () => {
    const res = await request(app(undefined))
      .get('/internal')
      .set('Authorization', `Bearer ${signServiceToken(SECRET, 'cart')}`);

    expect(res.status).toBe(401);
  });
});

describe('verifyToken', () => {
  it("returns the token's subject", () => {
    expect(verifyToken(jwt.sign({ sub: 'user-1' }, SECRET), SECRET)).toBe('user-1');
  });

  it('rejects a token without a subject', () => {
    expect(() => verifyToken(jwt.sign({}, SECRET), SECRET)).toThrow('invalid or expired');
  });

  it('rejects an unsigned token', () => {
    expect(() => verifyToken(jwt.sign({ sub: 'x' }, '', { algorithm: 'none' }), SECRET)).toThrow();
  });
});

describe('signServiceToken', () => {
  it('signs a short-lived token for the caller', () => {
    const payload = jwt.verify(signServiceToken(SECRET, 'cart'), SECRET) as jwt.JwtPayload;

    expect(payload.sub).toBe('cart');
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(60);
  });
});

describe('verifyAccessToken', () => {
  const keys = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  /** A token as the Auth Service issues it. */
  function authToken(claims: Record<string, unknown> = {}, options: jwt.SignOptions = {}): string {
    return jwt.sign({ token_type: 'access', email: 'a@example.com', ...claims }, keys.privateKey, {
      algorithm: 'RS256',
      issuer: AUTH_ISSUER,
      subject: 'user-1',
      // An explicit exp claim can't be combined with expiresIn.
      ...('exp' in claims ? {} : { expiresIn: 60 }),
      ...options,
    });
  }

  it("accepts the Auth Service's access token with its public key", () => {
    expect(verifyAccessToken(authToken(), { jwtPublicKey: keys.publicKey })).toEqual({
      userId: 'user-1',
      email: 'a@example.com',
    });
  });

  it.each([
    ['a refresh token', () => authToken({ token_type: 'refresh' })],
    ['another issuer', () => authToken({}, { issuer: 'someone-else' })],
    ['an expired token', () => authToken({ exp: 1 })],
    ['an HS256 token, even with a secret configured', () => jwt.sign({ sub: 'user-1' }, SECRET)],
  ])('rejects %s when a public key is configured', (_what, token) => {
    expect(() => verifyAccessToken(token(), { jwtPublicKey: keys.publicKey, jwtSecret: SECRET })).toThrow(
      expect.objectContaining({ status: 401, code: 'UNAUTHORIZED' }),
    );
  });

  it('accepts an HS256 development token when only a secret is configured', () => {
    expect(verifyAccessToken(jwt.sign({ sub: 'user-1' }, SECRET), { jwtSecret: SECRET })).toEqual({
      userId: 'user-1',
      email: undefined,
    });
  });

  it('rejects every token when neither key nor secret is configured', () => {
    expect(() => verifyAccessToken(authToken(), {})).toThrow(expect.objectContaining({ status: 401 }));
  });
});
