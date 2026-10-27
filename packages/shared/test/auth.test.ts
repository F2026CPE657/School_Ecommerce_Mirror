import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { requireServiceToken, signServiceToken, verifyToken } from '../src/auth.ts';
import { errorHandler } from '../src/errors.ts';

// Shared token helpers used by every service. Covers STP v1.1 §13.5
// (TC-INT-005 and TC-INT-008, both partial); see docs/stp.md.

const SECRET = 'test-secret';

function app(secret: string | undefined) {
  return express()
    .get('/internal', requireServiceToken(secret, ['cart']), (_req, res) => {
      res.send('ok');
    })
    .use(errorHandler);
}

// STP TC-INT-008 (SRS §3.1.4, §3.6.3): Verify internal endpoints reject a
// missing or wrong credential with 401. (partial: the shared middleware used by
// the Cart and Product Search internal routes rejects a missing, malformed,
// wrongly signed, expired, or disallowed-caller service token, and every token
// when no secret is configured; the credential is a service bearer token, not
// X-Internal-Key, and gateway reachability is not tested)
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

// STP TC-INT-005 (SRS §3.1.3 JWT Library): Verify each service verifies tokens
// locally without calling Auth, and rejects bad signatures, expired tokens, a
// foreign signing key, and a refresh token used as an access token.
// (partial: local verification that rejects unsigned and subject-less tokens;
// uses an HS256 shared secret rather than the Auth public key)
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

// Checks service tokens name the caller and live 60 s. Not an STP v1.1 test
// case.
describe('signServiceToken', () => {
  it('signs a short-lived token for the caller', () => {
    const payload = jwt.verify(signServiceToken(SECRET, 'cart'), SECRET) as jwt.JwtPayload;

    expect(payload.sub).toBe('cart');
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(60);
  });
});
