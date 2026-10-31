import { describe, expect, it } from 'vitest';

import { addressBody, PASSWORD, serviceToken, uniqueEmail, useAuthHarness } from './harness.ts';

// Behavior required by docs/FreshCart_AuthService_openapi.yaml and
// docs/auth-service-implementation-notes.md that NO test case in the STP
// (docs/Claude STP.pdf) covers. Each block cites the requirement it comes from
// instead of an STP ID. If the STP gains matching cases, move these into
// stp-*.test.ts under the new IDs.

const t = useAuthHarness();

// Not in STP. Source: implementation notes §7 ("Password-reset request returns
// an identical response whether or not the submitted email is registered").
// TC-ACC-012 covers enumeration only for login.
describe('[not in STP] password-reset request does not reveal which emails are registered', () => {
  it('gives an identical response for a registered and an unregistered email, and emails only the registered one', async () => {
    const user = await t.register();
    const unknown = uniqueEmail();

    const registered = await t.call('post', '/auth/password-reset/request', { body: { email: user.email } });
    const unregistered = await t.call('post', '/auth/password-reset/request', { body: { email: unknown } });

    expect(registered.status).toBe(202);
    expect(unregistered.status).toBe(202);
    expect(registered.body).toEqual(unregistered.body);
    expect(t.lastEmail(user.email, 'PASSWORD_RESET')).toBeDefined();
    expect(t.lastEmail(unknown, 'PASSWORD_RESET')).toBeUndefined();
  });
});

// Not in STP. Source: implementation notes §1 ("A password reset (password
// update + refresh-token revocation) must occur atomically") and OpenAPI
// /auth/password-reset/confirm ("all outstanding refresh tokens revoked").
describe('[not in STP] a password reset signs the user out everywhere', () => {
  it('revokes every outstanding refresh token', async () => {
    const user = await t.register();
    const sessions = [await t.login(user), await t.login(user)];
    await t.call('post', '/auth/password-reset/request', { body: { email: user.email } });
    const token = t.lastEmail(user.email, 'PASSWORD_RESET')!.data.token;

    await t.call('post', '/auth/password-reset/confirm', { body: { token, newPassword: 'N3w!Passw0rd' } });

    for (const { refreshToken } of sessions) {
      const res = await t.call('post', '/auth/refresh', { body: { refreshToken } });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('TOKEN_INVALID');
    }
  });
});

// Not in STP. Source: implementation notes §4 (the complexity policy applies
// "at registration and at password-reset confirmation"). TC-ACC-005's
// objective does not say where the policy applies; it is tested there at
// registration.
describe('[not in STP] password policy at password-reset confirmation', () => {
  it('rejects a weak new password and leaves the token usable for another try', async () => {
    const user = await t.register();
    await t.call('post', '/auth/password-reset/request', { body: { email: user.email } });
    const token = t.lastEmail(user.email, 'PASSWORD_RESET')!.data.token;

    const weak = await t.call('post', '/auth/password-reset/confirm', { body: { token, newPassword: 'weakpass' } });
    expect(weak.status).toBe(400);
    expect(weak.body.error.code).toBe('VALIDATION_ERROR');
    expect(weak.body.error.details.fields).toHaveProperty('newPassword');

    const strong = await t.call('post', '/auth/password-reset/confirm', { body: { token, newPassword: 'N3w!Passw0rd' } });
    expect(strong.status).toBe(200);
  });

  it("rejects a new password containing the user's email", async () => {
    const user = await t.register();
    await t.call('post', '/auth/password-reset/request', { body: { email: user.email } });
    const token = t.lastEmail(user.email, 'PASSWORD_RESET')!.data.token;

    const res = await t.call('post', '/auth/password-reset/confirm', {
      body: { token, newPassword: `A1!${user.email.split('@')[0]}` },
    });

    expect(res.status).toBe(400);
  });
});

// Not in STP. Source: implementation choice (bcrypt only uses the first 72
// bytes of a password). Rejecting longer passwords keeps the extra characters
// from being silently ignored.
describe('[not in STP] password length upper bound', () => {
  it('accepts a 72-byte password and rejects a 73-byte one', async () => {
    const register = (password: string) =>
      t.call('post', '/auth/register', { body: { email: uniqueEmail(), password, displayName: 'Casey' } });

    expect((await register('Aa1!' + 'x'.repeat(68))).status).toBe(201);
    const res = await register('Aa1!' + 'x'.repeat(69));
    expect(res.status).toBe(400);
    expect(res.body.error.details.fields.password).toContain('must be at most 72 bytes');
  });
});

// Not in STP. Source: OpenAPI /auth/verify and /auth/password-reset/confirm
// (400 TOKEN_INVALID). TC-ACC-008 and TC-ACC-016 cover only expired or used
// tokens, not ones that were never issued.
describe('[not in STP] tokens that were never issued', () => {
  it('rejects an unknown verification token with 400 TOKEN_INVALID', async () => {
    const res = await t.call('post', '/auth/verify', { body: { token: 'never-issued' } });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });

  it('rejects an unknown password-reset token with 400 TOKEN_INVALID', async () => {
    const res = await t.call('post', '/auth/password-reset/confirm', {
      body: { token: 'never-issued', newPassword: 'N3w!Passw0rd' },
    });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });
});

// Not in STP. Source: OpenAPI /auth/logout (400 TOKEN_INVALID: "refresh token
// does not belong to caller or already revoked"). TC-ACC-020 covers only a
// successful logout; TC-SEC-006's IDOR list does not include sessions.
describe('[not in STP] logout rejects refresh tokens it should not revoke', () => {
  it("refuses to revoke another user's refresh token, which keeps working", async () => {
    const alice = await t.newUser();
    const bob = await t.newUser();

    const res = await t.call('post', '/auth/logout', { token: bob.accessToken, body: { refreshToken: alice.refreshToken } });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
    expect((await t.call('post', '/auth/refresh', { body: { refreshToken: alice.refreshToken } })).status).toBe(200);
  });

  it('rejects logging out the same refresh token twice', async () => {
    const user = await t.newUser();
    await t.call('post', '/auth/logout', { token: user.accessToken, body: { refreshToken: user.refreshToken } });

    const res = await t.call('post', '/auth/logout', { token: user.accessToken, body: { refreshToken: user.refreshToken } });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });

  it('rejects something that is not a refresh token', async () => {
    const user = await t.newUser();

    const res = await t.call('post', '/auth/logout', { token: user.accessToken, body: { refreshToken: user.accessToken } });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });
});

// Not in STP. Source: OpenAPI /auth/addresses/{addressId} and
// /internal/addresses/{addressId} (404 RESOURCE_NOT_FOUND). TC-ACC-014 covers
// only successful address operations.
describe('[not in STP] addresses that do not exist', () => {
  const missing = '00000000-0000-4000-8000-000000000000';

  it.each([
    ['update', 'put', `/auth/addresses/${missing}`],
    ['delete', 'delete', `/auth/addresses/${missing}`],
    ['internal lookup', 'get', `/internal/addresses/${missing}`],
    ['malformed id', 'put', '/auth/addresses/not-a-uuid'],
  ] as const)('returns 404 RESOURCE_NOT_FOUND (%s)', async (_case, method, path) => {
    const user = await t.newUser();

    const res = await t.call(method, path, { token: user.accessToken, body: method === 'put' ? { city: 'x' } : undefined });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('RESOURCE_NOT_FOUND');
  });

  it('returns 404 when deleting an address a second time', async () => {
    const user = await t.newUser();
    const added = await t.call('post', '/auth/addresses', { token: user.accessToken, body: addressBody() });
    await t.call('delete', `/auth/addresses/${added.body.id}`, { token: user.accessToken });

    const res = await t.call('delete', `/auth/addresses/${added.body.id}`, { token: user.accessToken });

    expect(res.status).toBe(404);
  });
});

// Not in STP. Source: existing service convention (every service answers
// unknown routes with a JSON 404; see packages/shared/src/errors.ts).
// Not in STP. Source: the shared service registry (INTERNAL_CALLERS in
// @ecommerce/shared): only the Checkout/Order Service may call /internal/*,
// identified by its own service token on top of the customer's access token.
describe('[not in STP] /internal requires the calling service to identify itself', () => {
  async function savedAddress() {
    const user = await t.newUser();
    const added = await t.call('post', '/auth/addresses', { token: user.accessToken, body: addressBody() });
    return { user, path: `/internal/addresses/${added.body.id}` };
  }

  it.each([
    ['no service token', null],
    ['a service token for a service other than Checkout', serviceToken('cart')],
    ['a wrongly signed service token', serviceToken('checkout', 'not-the-secret')],
    ["the customer's own access token in place of a service token", 'customer'],
  ])('rejects a call with %s with 401, disclosing nothing', async (_case, service) => {
    const { user, path } = await savedAddress();

    const res = await t.call('get', path, {
      token: user.accessToken,
      serviceToken: service === 'customer' ? user.accessToken : service,
    });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: { code: 'UNAUTHORIZED', message: expect.any(String), details: {} } });
    expect(res.text).not.toContain('Main St');
  });

  it("answers Checkout's call made on the owner's behalf", async () => {
    const { user, path } = await savedAddress();

    const res = await t.call('get', path, { token: user.accessToken, serviceToken: serviceToken('checkout') });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ line1: '1 Main St' });
  });
});

describe('[not in STP] unknown routes', () => {
  it('returns 404', async () => {
    const res = await t.call('get', '/auth/nope');

    expect(res.status).toBe(404);
  });

  it('does not treat a misspelled route as a login', async () => {
    const res = await t.call('post', '/auth/logins', { body: { email: uniqueEmail(), password: PASSWORD } });

    expect(res.status).toBe(404);
  });
});
