import { describe, expect, it } from 'vitest';

import { addressBody, PASSWORD, uniqueEmail, useAuthHarness } from './harness.ts';

// Auth Service behavior written before STP v1.1 (docs/stp.md) had matching
// cases. STP v1.1 now covers several of these blocks, at least in part
// (TC-ACC-014, 028, 029, 030, 034); those carry the STP ID. The rest are
// still not traced to an STP v1.1 test case and cite the requirement they
// come from (docs/AuthService_openapi.yaml and the Auth ICD) instead.

const t = useAuthHarness();

// STP TC-ACC-028 (FR-1.17): Verify a reset request for a registered email
// dispatches a reset email with a time-limited, single-use token, and that a
// request for an unregistered email returns the identical 202 response.
// (partial: the identical 202 and that only the registered email is mailed;
// the token itself is checked in stp-accounts.test.ts)
describe('TC-ACC-028: password-reset request does not reveal which emails are registered', () => {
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

// STP TC-ACC-029 (FR-1.18): Verify a valid reset token sets a new password
// that must satisfy the FR-1.4 policy, that the old password stops working,
// and that all of the user's refresh tokens are revoked. (partial: all
// refresh tokens are revoked)
describe('TC-ACC-029: a password reset signs the user out everywhere', () => {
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

// STP TC-ACC-029 (FR-1.18): Verify a valid reset token sets a new password
// that must satisfy the FR-1.4 policy. (partial: a weak password and one
// containing the email are rejected at reset confirmation)
describe('TC-ACC-029: password policy at password-reset confirmation', () => {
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

// A 72-byte password upper bound (bcrypt only uses the first 72 bytes, so
// longer passwords are rejected rather than silently truncated). Not an STP
// v1.1 test case.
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

// STP TC-ACC-014, TC-ACC-030: one-time tokens that were never issued. Each it
// below names the case it verifies.
describe('TC-ACC-014, TC-ACC-030: tokens that were never issued', () => {
  // STP TC-ACC-014 (FR-1.6): a malformed or unknown verification token returns
  // 400 ONE_TIME_TOKEN_INVALID. (partial: an unknown token returns 400,
  // asserted as code TOKEN_INVALID)
  it('rejects an unknown verification token with 400 TOKEN_INVALID', async () => {
    const res = await t.call('post', '/auth/verify', { body: { token: 'never-issued' } });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });

  // STP TC-ACC-030 (FR-1.18): an unknown reset token returns 400
  // ONE_TIME_TOKEN_INVALID. (partial: asserted as code TOKEN_INVALID)
  it('rejects an unknown password-reset token with 400 TOKEN_INVALID', async () => {
    const res = await t.call('post', '/auth/password-reset/confirm', {
      body: { token: 'never-issued', newPassword: 'N3w!Passw0rd' },
    });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });
});

// Logout refuses refresh tokens it should not revoke. Source: OpenAPI
// /auth/logout (TOKEN_INVALID: "refresh token does not belong to caller or
// already revoked"). The first it is traced below; the others are not STP
// v1.1 test cases.
describe('TC-ACC-034: logout rejects refresh tokens it should not revoke', () => {
  // STP TC-ACC-034 (FR-1.22): a refresh token belonging to another user is
  // rejected with 401 TOKEN_INVALID. (partial: rejected with TOKEN_INVALID,
  // but this asserts status 400, not 401)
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

// Addresses that do not exist return 404 RESOURCE_NOT_FOUND (OpenAPI
// /auth/addresses/{addressId} and /internal/addresses/{addressId}). Not an STP
// v1.1 test case. Note: TC-ACC-027 and TC-SEC-006 expect the same 403
// FORBIDDEN here as for another user's address, so this asserts the opposite.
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

// Unknown routes return a JSON 404 (service convention; see
// packages/shared/src/errors.ts). Not an STP v1.1 test case.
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
