import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';

import { ISSUER } from '../src/app.ts';

import { addressBody, PASSWORD, testKeys, uniqueEmail, uniqueIp, useAuthHarness } from './harness.ts';

// Automated tests for STP §13.1 "User Account Management" (docs/Claude STP.pdf),
// the TC-ACC cases the Auth Service implements. Each describe block is named
// after, and commented with, the STP test case it verifies.
//
// Not here, because they belong to other services: TC-ACC-017 (cart
// persistence, Cart Service) and TC-ACC-018/019 (order history,
// Checkout/Order Service).

const t = useAuthHarness('auth_test_accounts');

// STP TC-ACC-001 (FR-1.1): Verify a guest user can register a new account by
// supplying email, password, and display name.
describe('TC-ACC-001: register a new account', () => {
  it('creates the account and returns it, without any password data', async () => {
    const email = uniqueEmail();
    const res = await t.call('post', '/auth/register', {
      body: { email, password: PASSWORD, displayName: 'Casey Jones' },
    });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      user: {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        email,
        displayName: 'Casey Jones',
        emailVerified: false,
        contactPhone: null,
        createdAt: expect.any(String),
      },
    });
    expect(res.text).not.toMatch(/password/i);

    const { rows } = await t.pool.query('SELECT email FROM auth.users WHERE id = $1', [res.body.user.id]);
    expect(rows).toEqual([{ email }]);
  });

  it('stores the email lower-cased', async () => {
    const email = uniqueEmail();
    const res = await t.call('post', '/auth/register', {
      body: { email: email.toUpperCase(), password: PASSWORD, displayName: 'Casey' },
    });

    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe(email);
  });
});

// STP TC-ACC-002 (FR-1.1): Verify registration is rejected when a required
// field (email, password, or display name) is missing.
describe('TC-ACC-002: registration rejects missing required fields', () => {
  it.each(['email', 'password', 'displayName'])('rejects a request without %s', async (field) => {
    const body: Record<string, string> = { email: uniqueEmail(), password: PASSWORD, displayName: 'Casey' };
    delete body[field];

    const res = await t.call('post', '/auth/register', { body });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { fields: { [field]: 'is required' } } });
  });

  it('rejects a blank display name', async () => {
    const res = await t.call('post', '/auth/register', {
      body: { email: uniqueEmail(), password: PASSWORD, displayName: '   ' },
    });

    expect(res.status).toBe(400);
    expect(res.body.error.details.fields).toHaveProperty('displayName');
  });

  it('creates no account when rejected', async () => {
    const email = uniqueEmail();
    await t.call('post', '/auth/register', { body: { email, displayName: 'Casey' } });

    const { rows } = await t.pool.query('SELECT 1 FROM auth.users WHERE email = $1', [email]);
    expect(rows).toHaveLength(0);
  });
});

// STP TC-ACC-003 (FR-1.2): Verify the system rejects syntactically malformed
// email addresses at registration.
describe('TC-ACC-003: registration rejects malformed email addresses', () => {
  it.each(['plainaddress', '@example.com', 'no-at.example.com', 'user@nodot', 'two@@example.com', 'has space@example.com', 'user@'])(
    'rejects %j',
    async (email) => {
      const res = await t.call('post', '/auth/register', { body: { email, password: PASSWORD, displayName: 'Casey' } });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { fields: { email: 'must be a valid email address' } },
      });
    },
  );
});

// STP TC-ACC-004 (FR-1.3): Verify registration is rejected when the submitted
// email is already associated with an existing account.
describe('TC-ACC-004: registration rejects an email already on file', () => {
  it('returns 409 EMAIL_ALREADY_EXISTS', async () => {
    const user = await t.register();

    const res = await t.call('post', '/auth/register', {
      body: { email: user.email, password: PASSWORD, displayName: 'Someone Else' },
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
  });

  it('treats emails differing only in case as the same', async () => {
    const user = await t.register();

    const res = await t.call('post', '/auth/register', {
      body: { email: user.email.toUpperCase(), password: PASSWORD, displayName: 'Someone Else' },
    });

    expect(res.status).toBe(409);
    const { rows } = await t.pool.query('SELECT 1 FROM auth.users WHERE email = $1', [user.email]);
    expect(rows).toHaveLength(1);
  });
});

// STP TC-ACC-005 (FR-1.4): Verify password-complexity rules are enforced
// (length >= 8, upper/lower case, number, symbol, and rejection of passwords
// containing the user's email or display name).
describe('TC-ACC-005: password complexity rules', () => {
  const register = (password: string, displayName = 'Test User', email = uniqueEmail()) =>
    t.call('post', '/auth/register', { body: { email, password, displayName } });

  it.each([
    ['7 characters (one under the minimum)', 'Ab1!xyz', 'must be at least 8 characters'],
    ['no uppercase letter', 'ab1!xyzw', 'must contain an uppercase letter'],
    ['no lowercase letter', 'AB1!XYZW', 'must contain a lowercase letter'],
    ['no numeral', 'Abc!xyzw', 'must contain a numeral'],
    ['no symbol', 'Ab12xyzw', 'must contain a symbol'],
  ])('rejects a password with %s', async (_case, password, problem) => {
    const res = await register(password);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.fields.password).toContain(problem);
  });

  it('accepts exactly 8 characters meeting every rule (boundary)', async () => {
    expect((await register('Ab1!xyzw')).status).toBe(201);
  });

  it("rejects a password containing the email's local part, ignoring case", async () => {
    const email = uniqueEmail();
    const localPart = email.split('@')[0]!;

    const res = await register(`X1!${localPart.toUpperCase()}`, 'Test User', email);

    expect(res.status).toBe(400);
    expect(res.body.error.details.fields.password).toContain('must not contain your email address');
  });

  it('rejects a password containing the display name, ignoring case', async () => {
    const res = await register('Pw1!CASEYxx', 'Casey');

    expect(res.status).toBe(400);
    expect(res.body.error.details.fields.password).toContain('must not contain your display name');
  });

  it('lists every rule a password breaks', async () => {
    const res = await register('abc');

    expect(res.body.error.details.fields.password.split('; ')).toEqual([
      'must be at least 8 characters',
      'must contain an uppercase letter',
      'must contain a numeral',
      'must contain a symbol',
    ]);
  });
});

// STP TC-ACC-006 (FR-1.5): Verify a verification email is sent to the provided
// address immediately after successful registration.
describe('TC-ACC-006: verification email sent on registration', () => {
  it('hands an EMAIL_VERIFICATION notification to the Notification Component', async () => {
    const before = Date.now();
    const user = await t.register({ displayName: 'Casey Jones' });

    const email = t.lastEmail(user.email, 'EMAIL_VERIFICATION');
    expect(email).toEqual({
      to: user.email,
      template: 'EMAIL_VERIFICATION',
      data: { displayName: 'Casey Jones', token: expect.any(String), expiresAt: expect.any(String) },
    });
    // Time-limited: 24 hours by default.
    const expiresIn = Date.parse(email!.data.expiresAt) - before;
    expect(expiresIn).toBeGreaterThan(86_400_000 - 60_000);
    expect(expiresIn).toBeLessThan(86_400_000 + 60_000);
  });

  it('sends nothing when registration fails', async () => {
    const user = await t.register();
    const count = t.sent.length;

    await t.call('post', '/auth/register', { body: { email: user.email, password: PASSWORD, displayName: 'X' } });

    expect(t.sent).toHaveLength(count);
  });
});

// STP TC-ACC-007 (FR-1.6): Verify an unverified account is denied full account
// privileges until the email address is verified.
//
// The Auth Service's part of this is reporting verification status: the
// email_verified claim, which the services that grant privileges (e.g.
// Checkout) check locally. Those services' own tests cover the denial itself.
describe('TC-ACC-007: unverified accounts are marked until verified', () => {
  it('marks the account and its tokens unverified before verification', async () => {
    const user = await t.register();
    const { accessToken } = await t.login(user);

    expect(jwt.decode(accessToken)).toMatchObject({ email_verified: false });
    const profile = await t.call('get', '/auth/profile', { token: accessToken });
    expect(profile.body.emailVerified).toBe(false);
  });

  it('marks the account and newly issued tokens verified afterwards', async () => {
    const user = await t.register();
    const { refreshToken } = await t.login(user);

    const res = await t.call('post', '/auth/verify', { body: { token: user.verificationToken } });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ verified: true, userId: user.id });

    const refreshed = await t.call('post', '/auth/refresh', { body: { refreshToken } });
    expect(jwt.decode(refreshed.body.accessToken)).toMatchObject({ email_verified: true });
    const { accessToken } = await t.login(user);
    expect(jwt.decode(accessToken)).toMatchObject({ email_verified: true });
    const profile = await t.call('get', '/auth/profile', { token: accessToken });
    expect(profile.body.emailVerified).toBe(true);
  });
});

// STP TC-ACC-008 (FR-1.6): Verify an expired or previously used verification
// link/code is rejected.
describe('TC-ACC-008: expired or used verification tokens are rejected', () => {
  it('rejects a token that was already used', async () => {
    const user = await t.register();
    await t.call('post', '/auth/verify', { body: { token: user.verificationToken } });

    const res = await t.call('post', '/auth/verify', { body: { token: user.verificationToken } });

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('rejects an expired token and leaves the account unverified', async () => {
    const user = await t.register();
    await t.pool.query(
      "UPDATE auth.email_verification_tokens SET expires_at = now() - interval '1 second' WHERE user_id = $1",
      [user.id],
    );

    const res = await t.call('post', '/auth/verify', { body: { token: user.verificationToken } });

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
    const { rows } = await t.pool.query('SELECT email_verified FROM auth.users WHERE id = $1', [user.id]);
    expect(rows).toEqual([{ email_verified: false }]);
  });

  it('lets only one of two simultaneous uses succeed', async () => {
    const user = await t.register();

    const results = await Promise.all([
      t.call('post', '/auth/verify', { body: { token: user.verificationToken } }),
      t.call('post', '/auth/verify', { body: { token: user.verificationToken } }),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual([200, 410]);
  });
});

// STP TC-ACC-009 (FR-1.7): Verify authentication with valid email/password
// issues a correctly signed JWT access token.
describe('TC-ACC-009: login issues a correctly signed access token', () => {
  it('returns a token pair and the user', async () => {
    const user = await t.register();

    const res = await t.call('post', '/auth/login', { body: { email: user.email, password: user.password } });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
      tokenType: 'Bearer',
      expiresIn: 900,
      user: expect.objectContaining({ id: user.id, email: user.email }),
    });
  });

  it("signs the access token with RS256, verifiable with the Auth Service's public key", async () => {
    const user = await t.register();
    const { accessToken } = await t.login(user);

    const claims = jwt.verify(accessToken, testKeys.publicKey, { algorithms: ['RS256'], issuer: ISSUER });

    expect(claims).toMatchObject({ sub: user.id, email: user.email, token_type: 'access' });
    expect(jwt.decode(accessToken, { complete: true })?.header.alg).toBe('RS256');
  });

  it('accepts the email in any case', async () => {
    const user = await t.register();

    const res = await t.call('post', '/auth/login', { body: { email: user.email.toUpperCase(), password: user.password } });

    expect(res.status).toBe(200);
  });
});

// STP TC-ACC-010 (FR-1.8): Verify a refresh token can be used to obtain a new
// access token without re-entering credentials.
describe('TC-ACC-010: refresh token obtains a new access token', () => {
  it('issues a new, working access token from the refresh token alone', async () => {
    const user = await t.register();
    const { accessToken, refreshToken } = await t.login(user);

    const res = await t.call('post', '/auth/refresh', { body: { refreshToken } });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ accessToken: expect.any(String), tokenType: 'Bearer', expiresIn: 900 });
    expect(res.body.accessToken).not.toBe(accessToken);
    expect(jwt.decode(res.body.accessToken)).toMatchObject({ sub: user.id, token_type: 'access' });
    const profile = await t.call('get', '/auth/profile', { token: res.body.accessToken });
    expect(profile.status).toBe(200);
  });

  it('can be used repeatedly until it expires or is revoked', async () => {
    const { refreshToken } = await t.newUser();

    for (let i = 0; i < 3; i++) {
      expect((await t.call('post', '/auth/refresh', { body: { refreshToken } })).status).toBe(200);
    }
  });
});

// STP TC-ACC-011 (FR-1.9): Verify authentication attempts with invalid
// credentials are rejected.
describe('TC-ACC-011: invalid credentials are rejected', () => {
  it('rejects a wrong password', async () => {
    const user = await t.register();

    const res = await t.call('post', '/auth/login', { body: { email: user.email, password: 'Wr0ng!Pass' } });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(res.body).not.toHaveProperty('accessToken');
  });

  it('rejects an unregistered email', async () => {
    const res = await t.call('post', '/auth/login', { body: { email: uniqueEmail(), password: PASSWORD } });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects a missing password', async () => {
    const user = await t.register();

    const res = await t.call('post', '/auth/login', { body: { email: user.email } });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

// STP TC-ACC-012 (FR-1.10): Verify the failed-login response does not disclose
// whether the email or the password was incorrect.
describe('TC-ACC-012: failed login does not disclose which field was wrong', () => {
  it('gives an identical response for a wrong password and an unknown email', async () => {
    const user = await t.register();

    const wrongPassword = await t.call('post', '/auth/login', { body: { email: user.email, password: 'Wr0ng!Pass' } });
    const unknownEmail = await t.call('post', '/auth/login', { body: { email: uniqueEmail(), password: user.password } });

    expect(wrongPassword.status).toBe(unknownEmail.status);
    expect(wrongPassword.body).toEqual(unknownEmail.body);
    expect(wrongPassword.body.error.message).not.toMatch(/password is|email is|not found|no account/i);
  });
});

// STP TC-ACC-013 (FR-1.11): Verify the account or source is locked or
// throttled after three consecutive failed authentication attempts.
describe('TC-ACC-013: lockout after three consecutive failures', () => {
  const login = (email: string, password: string, ip = uniqueIp()) =>
    t.call('post', '/auth/login', { body: { email, password }, ip });

  it('locks the account after three failures, even from different IPs', async () => {
    const user = await t.register();
    for (let i = 0; i < 3; i++) {
      expect((await login(user.email, 'Wr0ng!Pass')).status).toBe(401);
    }

    // Even the right password is refused while locked.
    const res = await login(user.email, user.password);

    expect(res.status).toBe(423);
    expect(res.body.error.code).toBe('ACCOUNT_LOCKED');
  });

  it('locks the source IP after three failures, even across different accounts', async () => {
    const ip = uniqueIp();
    for (let i = 0; i < 3; i++) {
      expect((await login(uniqueEmail(), 'Wr0ng!Pass', ip)).status).toBe(401);
    }
    const user = await t.register();

    expect((await login(user.email, user.password, ip)).status).toBe(423);
    // The account itself isn't locked: another IP gets in.
    expect((await login(user.email, user.password)).status).toBe(200);
  });

  it('does not lock after two failures', async () => {
    const user = await t.register();
    await login(user.email, 'Wr0ng!Pass');
    await login(user.email, 'Wr0ng!Pass');

    expect((await login(user.email, user.password)).status).toBe(200);
  });

  it('counts only consecutive failures: a successful login resets the count', async () => {
    const user = await t.register();
    const ip = uniqueIp();
    await login(user.email, 'Wr0ng!Pass', ip);
    await login(user.email, 'Wr0ng!Pass', ip);
    expect((await login(user.email, user.password, ip)).status).toBe(200);
    await login(user.email, 'Wr0ng!Pass', ip);
    await login(user.email, 'Wr0ng!Pass', ip);

    expect((await login(user.email, user.password, ip)).status).toBe(200);
  });

  it('unlocks once the lockout period has passed', async () => {
    const user = await t.register();
    for (let i = 0; i < 3; i++) await login(user.email, 'Wr0ng!Pass');
    expect((await login(user.email, user.password)).status).toBe(423);

    await t.pool.query(
      "UPDATE auth.auth_failure_counters SET locked_until = now() - interval '1 second' WHERE account_key = $1",
      [`account:${user.email}`],
    );

    expect((await login(user.email, user.password)).status).toBe(200);
  });

  it('locks unregistered emails the same way, so lockouts reveal nothing', async () => {
    const email = uniqueEmail();
    for (let i = 0; i < 3; i++) await login(email, 'Wr0ng!Pass');

    expect((await login(email, 'Wr0ng!Pass')).status).toBe(423);
  });
});

// STP TC-ACC-014 (FR-1.12): Verify an authenticated user can view and update
// profile information, contact details, and saved shipping addresses.
describe('TC-ACC-014: view and update profile, contact details, and saved addresses', () => {
  it('returns the profile', async () => {
    const user = await t.newUser();

    const res = await t.call('get', '/auth/profile', { token: user.accessToken });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      emailVerified: false,
      contactPhone: null,
      createdAt: expect.any(String),
    });
  });

  it('updates the display name and contact phone', async () => {
    const user = await t.newUser();

    const res = await t.call('put', '/auth/profile', {
      token: user.accessToken,
      body: { displayName: 'New Name', contactPhone: '+1 (256) 555-0100' },
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ displayName: 'New Name', contactPhone: '+1 (256) 555-0100' });
    const again = await t.call('get', '/auth/profile', { token: user.accessToken });
    expect(again.body).toMatchObject({ displayName: 'New Name', contactPhone: '+1 (256) 555-0100' });
  });

  it('leaves omitted fields unchanged and clears the phone with null', async () => {
    const user = await t.newUser();
    await t.call('put', '/auth/profile', { token: user.accessToken, body: { contactPhone: '256-555-0100' } });

    const renamed = await t.call('put', '/auth/profile', { token: user.accessToken, body: { displayName: 'Renamed' } });
    expect(renamed.body).toMatchObject({ displayName: 'Renamed', contactPhone: '256-555-0100' });

    const cleared = await t.call('put', '/auth/profile', { token: user.accessToken, body: { contactPhone: null } });
    expect(cleared.body).toMatchObject({ displayName: 'Renamed', contactPhone: null });
  });

  it('adds, lists, updates, and deletes saved addresses', async () => {
    const user = await t.newUser();

    const added = await t.call('post', '/auth/addresses', { token: user.accessToken, body: addressBody({ country: 'us' }) });
    expect(added.status).toBe(201);
    expect(added.body).toEqual({
      id: expect.any(String),
      line1: '1 Main St',
      line2: null,
      city: 'Huntsville',
      region: 'AL',
      postalCode: '35801',
      country: 'US',
      isDefault: false,
    });
    const id = added.body.id;

    const listed = await t.call('get', '/auth/addresses', { token: user.accessToken });
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual({ addresses: [added.body] });

    const updated = await t.call('put', `/auth/addresses/${id}`, {
      token: user.accessToken,
      body: { line2: 'Suite 9', city: 'Madison' },
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({ ...added.body, line2: 'Suite 9', city: 'Madison' });

    const deleted = await t.call('delete', `/auth/addresses/${id}`, { token: user.accessToken });
    expect(deleted.status).toBe(204);
    const after = await t.call('get', '/auth/addresses', { token: user.accessToken });
    expect(after.body).toEqual({ addresses: [] });
  });

  it('keeps at most one default address, listed first', async () => {
    const user = await t.newUser();
    const first = await t.call('post', '/auth/addresses', {
      token: user.accessToken,
      body: addressBody({ line1: 'First', isDefault: true }),
    });
    await t.call('post', '/auth/addresses', { token: user.accessToken, body: addressBody({ line1: 'Second', isDefault: true }) });

    let list = await t.call('get', '/auth/addresses', { token: user.accessToken });
    expect(list.body.addresses.map((a: { line1: string; isDefault: boolean }) => [a.line1, a.isDefault])).toEqual([
      ['Second', true],
      ['First', false],
    ]);

    await t.call('put', `/auth/addresses/${first.body.id}`, { token: user.accessToken, body: { isDefault: true } });

    list = await t.call('get', '/auth/addresses', { token: user.accessToken });
    expect(list.body.addresses.map((a: { line1: string; isDefault: boolean }) => [a.line1, a.isDefault])).toEqual([
      ['First', true],
      ['Second', false],
    ]);
  });
});

// STP TC-ACC-015 (FR-1.13): Verify the password-reset workflow issues a
// time-limited, single-use token to the registered email and allows setting a
// new password.
describe('TC-ACC-015: password reset workflow', () => {
  it('emails a time-limited reset token and accepts it to set a new password', async () => {
    const user = await t.register({ displayName: 'Casey Jones' });
    const before = Date.now();

    const requested = await t.call('post', '/auth/password-reset/request', { body: { email: user.email } });
    expect(requested.status).toBe(202);

    const email = t.lastEmail(user.email, 'PASSWORD_RESET');
    expect(email).toEqual({
      to: user.email,
      template: 'PASSWORD_RESET',
      data: { displayName: 'Casey Jones', token: expect.any(String), expiresAt: expect.any(String) },
    });
    // Time-limited: 1 hour by default.
    const expiresIn = Date.parse(email!.data.expiresAt) - before;
    expect(expiresIn).toBeGreaterThan(3_600_000 - 60_000);
    expect(expiresIn).toBeLessThan(3_600_000 + 60_000);

    const confirmed = await t.call('post', '/auth/password-reset/confirm', {
      body: { token: email!.data.token, newPassword: 'N3w!Passw0rd' },
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body).toEqual({ success: true });

    const oldLogin = await t.call('post', '/auth/login', { body: { email: user.email, password: user.password } });
    expect(oldLogin.status).toBe(401);
    const newLogin = await t.call('post', '/auth/login', { body: { email: user.email, password: 'N3w!Passw0rd' } });
    expect(newLogin.status).toBe(200);
  });
});

// STP TC-ACC-016 (FR-1.13): Verify an expired or already-used password-reset
// token is rejected.
describe('TC-ACC-016: expired or used reset tokens are rejected', () => {
  async function resetToken(email: string): Promise<string> {
    await t.call('post', '/auth/password-reset/request', { body: { email } });
    return t.lastEmail(email, 'PASSWORD_RESET')!.data.token;
  }

  it('rejects a token that was already used', async () => {
    const user = await t.register();
    const token = await resetToken(user.email);
    await t.call('post', '/auth/password-reset/confirm', { body: { token, newPassword: 'N3w!Passw0rd' } });

    const res = await t.call('post', '/auth/password-reset/confirm', { body: { token, newPassword: 'An0ther!Pw' } });

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
    const login = await t.call('post', '/auth/login', { body: { email: user.email, password: 'N3w!Passw0rd' } });
    expect(login.status).toBe(200);
  });

  it('rejects an expired token and leaves the password unchanged', async () => {
    const user = await t.register();
    const token = await resetToken(user.email);
    await t.pool.query(
      "UPDATE auth.password_reset_tokens SET expires_at = now() - interval '1 second' WHERE user_id = $1",
      [user.id],
    );

    const res = await t.call('post', '/auth/password-reset/confirm', { body: { token, newPassword: 'N3w!Passw0rd' } });

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
    const login = await t.call('post', '/auth/login', { body: { email: user.email, password: user.password } });
    expect(login.status).toBe(200);
  });

  it('lets only one of two simultaneous uses succeed', async () => {
    const user = await t.register();
    const token = await resetToken(user.email);

    const results = await Promise.all([
      t.call('post', '/auth/password-reset/confirm', { body: { token, newPassword: 'N3w!Passw0rd' } }),
      t.call('post', '/auth/password-reset/confirm', { body: { token, newPassword: 'Diff3rent!Pw' } }),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual([200, 410]);
  });
});

// STP TC-ACC-020 (FR-1.17): Verify logging out invalidates the current
// session's refresh token.
describe("TC-ACC-020: logout invalidates the current session's refresh token", () => {
  it('revokes the refresh token so it can no longer be used', async () => {
    const user = await t.newUser();

    const res = await t.call('post', '/auth/logout', {
      token: user.accessToken,
      body: { refreshToken: user.refreshToken },
    });

    expect(res.status).toBe(204);
    const refresh = await t.call('post', '/auth/refresh', { body: { refreshToken: user.refreshToken } });
    expect(refresh.status).toBe(401);
    expect(refresh.body.error.code).toBe('TOKEN_INVALID');
  });

  it("leaves the user's other sessions signed in", async () => {
    const user = await t.register();
    const session1 = await t.login(user);
    const session2 = await t.login(user);

    await t.call('post', '/auth/logout', { token: session1.accessToken, body: { refreshToken: session1.refreshToken } });

    const refresh = await t.call('post', '/auth/refresh', { body: { refreshToken: session2.refreshToken } });
    expect(refresh.status).toBe(200);
  });

  it('records the revocation in refresh_tokens', async () => {
    const user = await t.newUser();
    const { jti } = jwt.decode(user.refreshToken) as { jti: string };

    await t.call('post', '/auth/logout', { token: user.accessToken, body: { refreshToken: user.refreshToken } });

    const { rows } = await t.pool.query('SELECT revoked_at FROM auth.refresh_tokens WHERE jti = $1', [jti]);
    expect(rows[0].revoked_at).toBeInstanceOf(Date);
  });
});
