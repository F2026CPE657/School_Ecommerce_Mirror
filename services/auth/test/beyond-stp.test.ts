import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { PASSWORD, addressBody, uniqueEmail, useAuthHarness } from './harness.ts';

// Auth Service behavior written before STP v1.1 (docs/stp.md) had matching
// cases. STP v1.1 now covers several of these blocks, at least in part
// (TC-ACC-014, 028, 029, 030, 034); those carry the STP ID. The rest are
// still not traced to an STP v1.1 test case and cite the requirement they
// come from (docs/openapi/auth-service.yaml and the Auth ICD) instead.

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

// STP TC-ACC-014, TC-ACC-030: one-time tokens that were never issued, or are
// missing or malformed. Each it below names the case it verifies.
describe('TC-ACC-014, TC-ACC-030: unknown, missing, and malformed one-time tokens', () => {
  const invalid = { error: { code: 'ONE_TIME_TOKEN_INVALID', message: expect.any(String), details: {} } };

  // STP TC-ACC-014 (FR-1.6): a malformed or unknown verification token returns
  // 400 ONE_TIME_TOKEN_INVALID.
  it('rejects an unknown verification token with 400 ONE_TIME_TOKEN_INVALID', async () => {
    const res = await t.call('post', '/auth/verify', { body: { token: 'never-issued' } });

    expect(res.status).toBe(400);
    expect(res.body).toEqual(invalid);
  });

  // STP TC-ACC-014 (FR-1.6): see above. Auth ICD AUTH-EXT-02: a missing or
  // over-long (more than 512 characters) token is ONE_TIME_TOKEN_INVALID, not
  // VALIDATION_ERROR.
  it.each([
    ['no body', undefined],
    ['an empty body', {}],
    ['an empty token', { token: '' }],
    ['a blank token', { token: '   ' }],
    ['a number', { token: 42 }],
    ['null', { token: null }],
    ['a 513-character token', { token: 'a'.repeat(513) }],
  ])('rejects a verification request with %s as 400 ONE_TIME_TOKEN_INVALID', async (_case, body) => {
    const res = await t.call('post', '/auth/verify', { body });

    expect(res.status).toBe(400);
    expect(res.body).toEqual(invalid);
  });

  // STP TC-ACC-030 (FR-1.18): an unknown reset token returns 400
  // ONE_TIME_TOKEN_INVALID.
  it('rejects an unknown password-reset token with 400 ONE_TIME_TOKEN_INVALID', async () => {
    const res = await t.call('post', '/auth/password-reset/confirm', {
      body: { token: 'never-issued', newPassword: 'N3w!Passw0rd' },
    });

    expect(res.status).toBe(400);
    expect(res.body).toEqual(invalid);
  });

  // STP TC-ACC-030 (FR-1.18): see above. Auth ICD AUTH-EXT-07: a missing or
  // over-long token is ONE_TIME_TOKEN_INVALID, checked before the new password.
  it.each([
    ['no token', { newPassword: 'N3w!Passw0rd' }],
    ['a non-string token', { token: ['x'], newPassword: 'N3w!Passw0rd' }],
    ['a 513-character token', { token: 'a'.repeat(513), newPassword: 'N3w!Passw0rd' }],
    ['no token and no new password', {}],
  ])('rejects a reset confirmation with %s as 400 ONE_TIME_TOKEN_INVALID', async (_case, body) => {
    const res = await t.call('post', '/auth/password-reset/confirm', { body });

    expect(res.status).toBe(400);
    expect(res.body).toEqual(invalid);
  });

  // STP TC-ACC-014 (FR-1.6), TC-ACC-030 (FR-1.18): see above. A body that
  // can't be parsed carries no token either.
  it.each(['/auth/verify', '/auth/password-reset/confirm'])('reports unparseable JSON on %s as ONE_TIME_TOKEN_INVALID', async (path) => {
    const res = await request(t.app).post(path).set('Content-Type', 'application/json').send('{"token":');

    expect(res.status).toBe(400);
    expect(res.body).toEqual(invalid);
  });

  // A well-formed token with no new password is a VALIDATION_ERROR. Not an
  // STP v1.1 test case.
  it('reports a missing new password as VALIDATION_ERROR', async () => {
    const res = await t.call('post', '/auth/password-reset/confirm', { body: { token: 'never-issued' } });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { fields: { newPassword: 'is required' } } });
  });
});

// The refresh token in the body of AUTH-EXT-04/05: missing or not a string is
// 400 VALIDATION_ERROR; any string that is not a usable refresh token is 401
// TOKEN_INVALID (Auth ICD AUTH-EXT-04, AUTH-EXT-05). Not an STP v1.1 test case.
describe('[not in STP] refresh token in the request body', () => {
  it.each([
    ['refresh', undefined],
    ['refresh', {}],
    ['refresh', { refreshToken: 42 }],
    ['logout', undefined],
    ['logout', {}],
    ['logout', { refreshToken: null }],
  ] as const)('POST /auth/%s with body %j is 400 VALIDATION_ERROR', async (route, body) => {
    const user = await t.newUser();

    const res = await t.call('post', `/auth/${route}`, { token: user.accessToken, body });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it.each([
    ['refresh', ''],
    ['refresh', 'not-a-jwt'],
    ['refresh', 'x'.repeat(5000)],
    ['logout', ''],
    ['logout', 'x'.repeat(5000)],
  ] as const)('POST /auth/%s with a malformed refresh token is 401 TOKEN_INVALID', async (route, refreshToken) => {
    const user = await t.newUser();

    const res = await t.call('post', `/auth/${route}`, { token: user.accessToken, body: { refreshToken } });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });
});

// A valid access token whose account has since been deleted. Source: Auth ICD
// §6 (deleted-account behaviour): adding an address is 401 UNAUTHORIZED, as on
// the profile endpoints, never a 500.
describe('[not in STP] adding an address for a deleted account', () => {
  it('returns 401 UNAUTHORIZED and writes nothing', async () => {
    const user = await t.newUser();
    await t.db.query('DELETE FROM users WHERE id = $1', [user.id]);

    const res = await t.call('post', '/auth/addresses', { token: user.accessToken, body: addressBody() });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
    const { rows } = await t.db.query('SELECT 1 FROM addresses WHERE user_id = $1', [user.id]);
    expect(rows).toHaveLength(0);
  });
});

// Logout refuses refresh tokens it should not revoke. Source: OpenAPI
// /auth/logout (TOKEN_INVALID: "refresh token does not belong to caller or
// already revoked"). The first it is traced below; the others are not STP
// v1.1 test cases.
describe('TC-ACC-034: logout rejects refresh tokens it should not revoke', () => {
  // STP TC-ACC-034 (FR-1.22): a refresh token belonging to another user is
  // rejected with 401 TOKEN_INVALID.
  it("refuses to revoke another user's refresh token, which keeps working", async () => {
    const alice = await t.newUser();
    const bob = await t.newUser();

    const res = await t.call('post', '/auth/logout', { token: bob.accessToken, body: { refreshToken: alice.refreshToken } });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
    expect((await t.call('post', '/auth/refresh', { body: { refreshToken: alice.refreshToken } })).status).toBe(200);
  });

  it('rejects logging out the same refresh token twice', async () => {
    const user = await t.newUser();
    await t.call('post', '/auth/logout', { token: user.accessToken, body: { refreshToken: user.refreshToken } });

    const res = await t.call('post', '/auth/logout', { token: user.accessToken, body: { refreshToken: user.refreshToken } });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });

  it('rejects something that is not a refresh token', async () => {
    const user = await t.newUser();

    const res = await t.call('post', '/auth/logout', { token: user.accessToken, body: { refreshToken: user.accessToken } });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });
});

// Unknown routes return the 404 RESOURCE_NOT_FOUND envelope (shared
// notFoundHandler, packages/shared/src/errors.ts). Not an STP v1.1 test case.
describe('[not in STP] unknown routes', () => {
  it('returns 404 RESOURCE_NOT_FOUND', async () => {
    const res = await t.call('get', '/auth/nope');

    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'RESOURCE_NOT_FOUND', details: {} });
  });

  it('does not treat a misspelled route as a login', async () => {
    const res = await t.call('post', '/auth/logins', { body: { email: uniqueEmail(), password: PASSWORD } });

    expect(res.status).toBe(404);
  });
});

// POST /auth/verify/resend: a new verification email for the signed-in user,
// so a lost or expired code is not a dead end (FR-1.5, FR-1.6). Beyond Auth
// ICD v1.2; not an STP v1.1 test case.
describe('[not in STP] resending the verification email', () => {
  /** Makes the user's verification tokens look `seconds` older, past the resend cooldown. */
  async function age(userId: string, seconds: number) {
    await t.db.query(
      `UPDATE auth.email_verification_tokens SET expires_at = expires_at - make_interval(secs => $2) WHERE user_id = $1`,
      [userId, seconds],
    );
  }

  it('emails a new code that verifies the account, and retires the old one', async () => {
    const user = await t.newUser({ verified: false });
    await age(user.id, 120);

    const res = await t.call('post', '/auth/verify/resend', { token: user.accessToken });

    expect(res.status).toBe(202);
    expect(res.body.emailVerified).toBe(false);
    const email = t.lastEmail(user.email, 'EMAIL_VERIFICATION')!;
    expect(email.data.token).not.toBe(user.verificationToken);
    expect(email.data.expiresAt).toBe(res.body.expiresAt);

    const old = await t.call('post', '/auth/verify', { body: { token: user.verificationToken } });
    expect(old.status).toBe(410);
    expect(old.body.error.code).toBe('ONE_TIME_TOKEN_EXPIRED');

    const fresh = await t.call('post', '/auth/verify', { body: { token: email.data.token } });
    expect(fresh.status).toBe(200);
  });

  it('rescues an account whose code expired', async () => {
    const user = await t.newUser({ verified: false });
    await age(user.id, 86_400 + 60);
    const expired = await t.call('post', '/auth/verify', { body: { token: user.verificationToken } });
    expect(expired.body.error.code).toBe('ONE_TIME_TOKEN_EXPIRED');

    await t.call('post', '/auth/verify/resend', { token: user.accessToken }).expect(202);
    await t.verify({ verificationToken: t.lastEmail(user.email, 'EMAIL_VERIFICATION')!.data.token });

    const profile = await t.call('get', '/auth/profile', { token: user.accessToken });
    expect(profile.status).toBe(200);
    expect(profile.body.emailVerified).toBe(true);
  });

  it('waits a minute between emails, with Retry-After', async () => {
    const user = await t.newUser({ verified: false });
    const before = t.sent.length;

    const res = await t.call('post', '/auth/verify/resend', { token: user.accessToken });

    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    const wait = Number(res.headers['retry-after']);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(60);
    expect(res.body.error.details.retryAfterSeconds).toBe(wait);
    expect(t.sent.length).toBe(before);
  });

  it('sends nothing to an already verified account', async () => {
    const user = await t.newUser();
    const before = t.sent.length;

    const res = await t.call('post', '/auth/verify/resend', { token: user.accessToken });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ emailVerified: true });
    expect(t.sent.length).toBe(before);
  });

  it('requires sign-in', async () => {
    const res = await t.call('post', '/auth/verify/resend');

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});
