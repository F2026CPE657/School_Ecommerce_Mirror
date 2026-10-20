import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { requireServiceToken, signServiceToken, verifyToken } from '../src/auth.ts';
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
