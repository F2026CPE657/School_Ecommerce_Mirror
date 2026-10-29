import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';

import { ISSUER } from '../src/app.ts';

import { addressBody, PASSWORD, testKeys, uniqueEmail, uniqueIp, useAuthHarness } from './harness.ts';

// Automated tests for STP v1.1 §13.1 "User Account Management" (docs/stp.md),
// the TC-ACC cases the Auth Service implements (TC-ACC-001..030 and
// TC-ACC-034). Each describe block is named after, and commented with, the
// STP test case(s) it verifies.
//
// Elsewhere in this service: TC-ACC-016's full claim set and TC-ACC-018/019
// (token lifetimes) are in stp-security.test.ts (TC-INT-005 block),
// TC-ACC-025 in its TC-REL-001 block, and TC-ACC-027 in its TC-SEC-006 block.
// Some negative halves (unknown or malformed one-time tokens, reset enumeration, reset
// revocation, logout of another user's token) are in beyond-stp.test.ts.
// Not here, because they belong to the Checkout Service: TC-ACC-031..033
// (order history).

const t = useAuthHarness();

// STP TC-ACC-001 (FR-1.1): Verify a guest user can register by supplying
// email, password, and display name, and that the account is created
// unverified (201, emailVerified = false).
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

    const { rows } = await t.db.query('SELECT email FROM auth.users WHERE id = $1', [res.body.user.id]);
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

// STP TC-ACC-002 (FR-1.1): Verify registration is rejected with 400
// VALIDATION_ERROR when email, password, or display name is missing, or the
// display name is outside 1-100 characters. (partial: missing fields and a
// blank display name; the 100-character upper bound is not tested)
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

    const { rows } = await t.db.query('SELECT 1 FROM auth.users WHERE email = $1', [email]);
    expect(rows).toHaveLength(0);
  });
});

// STP TC-ACC-003 (FR-1.2): Verify syntactically malformed email addresses are
// rejected at registration with 400 VALIDATION_ERROR.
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

// STP TC-ACC-004 (FR-1.3): Verify registration with an email already on file
// is rejected with 409 EMAIL_ALREADY_EXISTS.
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
    const { rows } = await t.db.query('SELECT 1 FROM auth.users WHERE email = $1', [user.email]);
    expect(rows).toHaveLength(1);
  });
});

// STP TC-ACC-005..011 (FR-1.4): the password policy (Auth ICD Table 5-3),
// applied at registration. Each it below names the case it verifies.
describe('TC-ACC-005..011: password complexity rules', () => {
  const register = (password: string, displayName = 'Test User', email = uniqueEmail()) =>
    t.call('post', '/auth/register', { body: { email, password, displayName } });

  // STP TC-ACC-005 (FR-1.4): minimum length: a 7-character password is
  // rejected. (partial: the 8-character acceptance is the next it)
  // STP TC-ACC-006 (FR-1.4): a password with no uppercase letter is rejected.
  // STP TC-ACC-007 (FR-1.4): a password with no lowercase letter is rejected.
  // STP TC-ACC-008 (FR-1.4): a password with no numeral is rejected.
  // STP TC-ACC-009 (FR-1.4): a password with no symbol is rejected.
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

  // STP TC-ACC-005 (FR-1.4): minimum length: an otherwise valid 8-character
  // password is accepted.
  it('accepts exactly 8 characters meeting every rule (boundary)', async () => {
    expect((await register('Ab1!xyzw')).status).toBe(201);
  });

  // STP TC-ACC-010 (FR-1.4): a password containing the local part of the
  // user's email address (before the @) is rejected, including when the case
  // differs.
  it("rejects a password containing the email's local part, ignoring case", async () => {
    const email = uniqueEmail();
    const localPart = email.split('@')[0]!;

    const res = await register(`X1!${localPart.toUpperCase()}`, 'Test User', email);

    expect(res.status).toBe(400);
    expect(res.body.error.details.fields.password).toContain('must not contain your email address');
  });

  // STP TC-ACC-011 (FR-1.4): a password containing the user's display name is
  // rejected, including when the case differs.
  it('rejects a password containing the display name, ignoring case', async () => {
    const res = await register('Pw1!CASEYxx', 'Casey');

    expect(res.status).toBe(400);
    expect(res.body.error.details.fields.password).toContain('must not contain your display name');
  });

  // Every broken rule is reported at once. Not an STP v1.1 test case.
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

// STP TC-ACC-012 (FR-1.5): Verify a verification email carrying a
// time-limited token is dispatched to the registered address after successful
// registration (recorded by the email stub).
describe('TC-ACC-012: verification email sent on registration', () => {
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

// STP TC-ACC-013 (FR-1.6): Verify that until POST /auth/verify succeeds,
// GET /auth/profile and PUT /auth/profile return 403 EMAIL_NOT_VERIFIED for the
// account, and that after verification both succeed and emailVerified is
// true.
describe('TC-ACC-013: the profile is unavailable until the email is verified', () => {
  const notVerified = { error: { code: 'EMAIL_NOT_VERIFIED', message: expect.any(String), details: {} } };

  it('denies GET and PUT /auth/profile with 403 EMAIL_NOT_VERIFIED and changes nothing', async () => {
    const user = await t.register();
    const { accessToken } = await t.login(user);
    expect(jwt.decode(accessToken)).toMatchObject({ email_verified: false });

    const read = await t.call('get', '/auth/profile', { token: accessToken });
    const update = await t.call('put', '/auth/profile', { token: accessToken, body: { displayName: 'Changed' } });
    // Checked before the body: an invalid body is still 403.
    const invalid = await t.call('put', '/auth/profile', { token: accessToken, body: { displayName: '' } });

    for (const res of [read, update, invalid]) {
      expect(res.status).toBe(403);
      expect(res.body).toEqual(notVerified);
    }
    const { rows } = await t.db.query('SELECT display_name FROM auth.users WHERE id = $1', [user.id]);
    expect(rows).toEqual([{ display_name: user.displayName }]);
  });

  it('allows both once verified, even with an access token issued before verification', async () => {
    const user = await t.register();
    const { accessToken, refreshToken } = await t.login(user);

    const res = await t.call('post', '/auth/verify', { body: { token: user.verificationToken } });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ verified: true, userId: user.id });

    // users.email_verified is read at request time (Auth ICD AUTH-EXT-08/09).
    const read = await t.call('get', '/auth/profile', { token: accessToken });
    expect(read.status).toBe(200);
    expect(read.body.emailVerified).toBe(true);
    const update = await t.call('put', '/auth/profile', { token: accessToken, body: { displayName: 'Changed' } });
    expect(update.status).toBe(200);
    expect(update.body).toMatchObject({ displayName: 'Changed', emailVerified: true });

    // Newly issued tokens carry the verified claim.
    const refreshed = await t.call('post', '/auth/refresh', { body: { refreshToken } });
    expect(jwt.decode(refreshed.body.accessToken)).toMatchObject({ email_verified: true });
    const again = await t.login(user);
    expect(jwt.decode(again.accessToken)).toMatchObject({ email_verified: true });
  });
});

// STP TC-ACC-014 (FR-1.6): Verify an expired or already-used verification
// token returns 410 ONE_TIME_TOKEN_EXPIRED and a malformed or unknown token
// returns 400 ONE_TIME_TOKEN_INVALID. (partial: expired and used tokens; the
// malformed and unknown half is in beyond-stp.test.ts)
describe('TC-ACC-014: expired or used verification tokens are rejected', () => {
  it('rejects a token that was already used', async () => {
    const user = await t.register();
    await t.call('post', '/auth/verify', { body: { token: user.verificationToken } });

    const res = await t.call('post', '/auth/verify', { body: { token: user.verificationToken } });

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ONE_TIME_TOKEN_EXPIRED');
  });

  it('rejects an expired token and leaves the account unverified', async () => {
    const user = await t.register();
    await t.db.query(
      "UPDATE auth.email_verification_tokens SET expires_at = now() - interval '1 second' WHERE user_id = $1",
      [user.id],
    );

    const res = await t.call('post', '/auth/verify', { body: { token: user.verificationToken } });

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ONE_TIME_TOKEN_EXPIRED');
    const { rows } = await t.db.query('SELECT email_verified FROM auth.users WHERE id = $1', [user.id]);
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

// STP TC-ACC-015 (FR-1.7), TC-ACC-016 (FR-1.8): login with valid credentials
// and the access token it issues. Each it below names the case it verifies.
describe('TC-ACC-015, TC-ACC-016: login issues a correctly signed access token', () => {
  // STP TC-ACC-015 (FR-1.7): Verify a registered user can authenticate with a
  // valid email and password (200 OK).
  // STP TC-ACC-017 (FR-1.9): a refresh token is issued at login. (partial: the
  // refresh itself is the TC-ACC-017 block below)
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

  // STP TC-ACC-016 (FR-1.8): Verify successful authentication issues an
  // RS256-signed access token whose claims match Auth ICD Table 5-1.
  // (partial: RS256 signature, sub, email, token_type, iss; the exact claim
  // set is checked in stp-security.test.ts, TC-INT-005 block)
  it("signs the access token with RS256, verifiable with the Auth Service's public key", async () => {
    const user = await t.register();
    const { accessToken } = await t.login(user);

    const claims = jwt.verify(accessToken, testKeys.publicKey, { algorithms: ['RS256'], issuer: ISSUER });

    expect(claims).toMatchObject({ sub: user.id, email: user.email, token_type: 'access' });
    expect(jwt.decode(accessToken, { complete: true })?.header.alg).toBe('RS256');
  });

  // STP TC-ACC-015 (FR-1.7): login succeeds with the email in any case.
  it('accepts the email in any case', async () => {
    const user = await t.register();

    const res = await t.call('post', '/auth/login', { body: { email: user.email.toUpperCase(), password: user.password } });

    expect(res.status).toBe(200);
  });
});

// STP TC-ACC-017 (FR-1.9): Verify a refresh token is issued at login and that
// POST /auth/refresh returns a new access token without re-entering
// credentials.
describe('TC-ACC-017: refresh token obtains a new access token', () => {
  it('issues a new, working access token from the refresh token alone', async () => {
    const user = await t.register();
    await t.verify(user);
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

// STP TC-ACC-020 (FR-1.12): Verify authentication is rejected with 401
// INVALID_CREDENTIALS for a wrong password and for an unknown email.
describe('TC-ACC-020: invalid credentials are rejected', () => {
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

// STP TC-ACC-021 (FR-1.13): Verify the rejection for an unknown email and for
// a wrong password are identical in status, error code, message, and body,
// with no measurable timing difference. (partial: identical status and body;
// timing is not measured)
describe('TC-ACC-021: failed login does not disclose which field was wrong', () => {
  it('gives an identical response for a wrong password and an unknown email', async () => {
    const user = await t.register();

    const wrongPassword = await t.call('post', '/auth/login', { body: { email: user.email, password: 'Wr0ng!Pass' } });
    const unknownEmail = await t.call('post', '/auth/login', { body: { email: uniqueEmail(), password: user.password } });

    expect(wrongPassword.status).toBe(unknownEmail.status);
    expect(wrongPassword.body).toEqual(unknownEmail.body);
    expect(wrongPassword.body.error.message).not.toMatch(/password is|email is|not found|no account/i);
  });
});

// STP TC-ACC-022, TC-ACC-023 (FR-1.14): per-account and per-IP lockout. Each
// it below names the case it verifies.
describe('TC-ACC-022, TC-ACC-023: lockout after three consecutive failures', () => {
  const login = (email: string, password: string, ip = uniqueIp()) =>
    t.call('post', '/auth/login', { body: { email, password }, ip });

  // STP TC-ACC-022 (FR-1.14): Verify three consecutive failures against one
  // account (from different source IPs) return 423 ACCOUNT_LOCKED and that the
  // correct password is also refused during the cool-down.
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

  // STP TC-ACC-023 (FR-1.14): Verify three consecutive failures from one source
  // IP (across different accounts) lock that IP only and that other IPs are
  // unaffected.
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

  // STP TC-ACC-022 (FR-1.14): two failures do not lock (boundary below three).
  it('does not lock after two failures', async () => {
    const user = await t.register();
    await login(user.email, 'Wr0ng!Pass');
    await login(user.email, 'Wr0ng!Pass');

    expect((await login(user.email, user.password)).status).toBe(200);
  });

  // STP TC-ACC-023 (FR-1.14): a successful login resets the counters.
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

  // STP TC-ACC-022 (FR-1.14): login succeeds after the cool-down.
  it('unlocks once the lockout period has passed', async () => {
    const user = await t.register();
    for (let i = 0; i < 3; i++) await login(user.email, 'Wr0ng!Pass');
    expect((await login(user.email, user.password)).status).toBe(423);

    await t.db.query(
      "UPDATE auth.auth_failure_counters SET locked_until = now() - interval '1 second' WHERE account_key = $1",
      [`account:${user.email}`],
    );

    expect((await login(user.email, user.password)).status).toBe(200);
  });

  // Unregistered emails lock like registered ones. Not an STP v1.1 test case.
  it('locks unregistered emails the same way, so lockouts reveal nothing', async () => {
    const email = uniqueEmail();
    for (let i = 0; i < 3; i++) await login(email, 'Wr0ng!Pass');

    expect((await login(email, 'Wr0ng!Pass')).status).toBe(423);
  });
});

// STP TC-ACC-024 (FR-1.15), TC-ACC-026 (FR-1.16): profile and saved
// addresses. Each it below names the case it verifies.
describe('TC-ACC-024, TC-ACC-026: view and update profile, contact details, and saved addresses', () => {
  // STP TC-ACC-024 (FR-1.15): Verify an authenticated user can view and update
  // their display name and contact phone. (partial: that the email cannot be
  // changed through PUT /auth/profile is not asserted)
  it('returns the profile', async () => {
    const user = await t.newUser();

    const res = await t.call('get', '/auth/profile', { token: user.accessToken });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      emailVerified: true,
      contactPhone: null,
      createdAt: expect.any(String),
    });
  });

  // STP TC-ACC-024 (FR-1.15): see above.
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

  // STP TC-ACC-024 (FR-1.15): see above.
  it('leaves omitted fields unchanged and clears the phone with null', async () => {
    const user = await t.newUser();
    await t.call('put', '/auth/profile', { token: user.accessToken, body: { contactPhone: '256-555-0100' } });

    const renamed = await t.call('put', '/auth/profile', { token: user.accessToken, body: { displayName: 'Renamed' } });
    expect(renamed.body).toMatchObject({ displayName: 'Renamed', contactPhone: '256-555-0100' });

    const cleared = await t.call('put', '/auth/profile', { token: user.accessToken, body: { contactPhone: null } });
    expect(cleared.body).toMatchObject({ displayName: 'Renamed', contactPhone: null });
  });

  // STP TC-ACC-026 (FR-1.16): Verify an authenticated user can add, list,
  // update, and delete saved shipping addresses, including setting the
  // default address.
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

  // STP TC-ACC-026 (FR-1.16): see above (the default address).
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

// STP TC-ACC-028 (FR-1.17): Verify a reset request for a registered email
// dispatches a reset email with a time-limited, single-use token, and that a
// request for an unregistered email returns the identical 202 response.
// (partial: the registered-email request and its time-limited token;
// single use is in the TC-ACC-030 block and the unregistered-email half in
// beyond-stp.test.ts)
//
// STP TC-ACC-029 (FR-1.18): Verify a valid reset token sets a new password
// that must satisfy the FR-1.4 policy, that the old password stops working,
// and that all of the user's refresh tokens are revoked. (partial: the new
// password works and the old one stops working; the policy and revocation
// are in beyond-stp.test.ts)
describe('TC-ACC-028, TC-ACC-029: password reset workflow', () => {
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

// STP TC-ACC-030 (FR-1.18): Verify an expired or already-used reset token
// returns 410 ONE_TIME_TOKEN_EXPIRED and an unknown token returns 400
// ONE_TIME_TOKEN_INVALID. (partial: expired and used tokens; the unknown and
// malformed half is in beyond-stp.test.ts)
describe('TC-ACC-030: expired or used reset tokens are rejected', () => {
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
    expect(res.body.error.code).toBe('ONE_TIME_TOKEN_EXPIRED');
    const login = await t.call('post', '/auth/login', { body: { email: user.email, password: 'N3w!Passw0rd' } });
    expect(login.status).toBe(200);
  });

  it('rejects an expired token and leaves the password unchanged', async () => {
    const user = await t.register();
    const token = await resetToken(user.email);
    await t.db.query(
      "UPDATE auth.password_reset_tokens SET expires_at = now() - interval '1 second' WHERE user_id = $1",
      [user.id],
    );

    const res = await t.call('post', '/auth/password-reset/confirm', { body: { token, newPassword: 'N3w!Passw0rd' } });

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ONE_TIME_TOKEN_EXPIRED');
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

// STP TC-ACC-034 (FR-1.22): Verify logout revokes the refresh token so a later
// refresh returns 401 TOKEN_INVALID, and that a refresh token belonging to
// another user is rejected with 401 TOKEN_INVALID. (partial: the revocation;
// the other-user half is in beyond-stp.test.ts)
describe("TC-ACC-034: logout invalidates the current session's refresh token", () => {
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

    const { rows } = await t.db.query<{ revoked_at: Date | null }>('SELECT revoked_at FROM auth.refresh_tokens WHERE jti = $1', [jti]);
    expect(rows[0]!.revoked_at).toBeInstanceOf(Date);
  });
});
