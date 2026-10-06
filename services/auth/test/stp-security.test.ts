import { createHmac, generateKeyPairSync, randomUUID } from 'node:crypto';

import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { dbDown } from '@ecommerce/shared/testing';

import { createApp, ISSUER } from '../src/app.ts';

import { addressBody, PASSWORD, testConfig, testKeys, uniqueEmail, useAuthHarness } from './harness.ts';

// Automated tests for the STP cases outside §13.1 that the Auth Service is
// responsible for (docs/Claude STP.pdf): §13.4 TC-CHK-004, §13.5 TC-INT,
// §13.6 TC-DB, §13.8 TC-SEC, and §13.9 TC-REL. Each describe block is named
// after, and commented with, the STP test case it verifies; where a case
// spans several services, the comment says which part is tested here.
//
// Not here: TC-SEC-003 (TLS 1.2+ is terminated at the API Gateway) and
// TC-SEC-004 (card data never reaches the Auth Service).

const t = useAuthHarness();

const now = () => Math.floor(Date.now() / 1000);
const b64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Signs access-token claims with `key` (default: the real private key), for tampering tests. */
function forgeAccessToken(
  sub: string,
  { key = testKeys.privateKey, claims = {} }: { key?: string; claims?: Record<string, unknown> } = {},
): string {
  return jwt.sign(
    { sub, email: 'x@example.com', email_verified: true, token_type: 'access', iss: ISSUER, jti: randomUUID(), ...claims },
    key,
    { algorithm: 'RS256' },
  );
}

// STP TC-CHK-004 (FR-4.4): Verify a registered user can select a previously
// saved address instead of entering a new one.
//
// The Auth Service's part: the internal lookup the Checkout/Order Service uses
// to resolve the selected address (implementation notes §3.2).
describe('TC-CHK-004: saved address can be resolved for checkout', () => {
  it('returns the saved address, without isDefault, to a caller forwarding the owner’s token', async () => {
    const user = await t.newUser();
    const added = await t.call('post', '/auth/addresses', { token: user.accessToken, body: addressBody({ isDefault: true }) });

    const res = await t.call('get', `/internal/addresses/${added.body.id}`, { token: user.accessToken });

    expect(res.status).toBe(200);
    const { isDefault: _isDefault, ...expected } = added.body;
    expect(res.body).toEqual(expected);
  });
});

// STP TC-INT-003 (SRS §3.1.3, Email Delivery Service): Verify transactional
// emails (registration verification, password reset, order notifications) are
// dispatched correctly through the configured email provider.
//
// The Auth Service's part: handing the verification and reset emails to the
// Notification Component in the §3.1 contract shape. Delivery through the
// provider belongs to the Notification Component.
describe('TC-INT-003: transactional emails are dispatched in the Notification contract shape', () => {
  const contract = (to: string, template: string) => ({
    to,
    template,
    data: {
      displayName: expect.any(String),
      token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      expiresAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
    },
  });

  it('dispatches EMAIL_VERIFICATION on registration', async () => {
    const user = await t.register();

    expect(t.lastEmail(user.email, 'EMAIL_VERIFICATION')).toEqual(contract(user.email, 'EMAIL_VERIFICATION'));
  });

  it('dispatches PASSWORD_RESET on a reset request', async () => {
    const user = await t.register();
    await t.call('post', '/auth/password-reset/request', { body: { email: user.email } });

    expect(t.lastEmail(user.email, 'PASSWORD_RESET')).toEqual(contract(user.email, 'PASSWORD_RESET'));
  });

  it('emails a different token each time', async () => {
    const user = await t.register();
    await t.call('post', '/auth/password-reset/request', { body: { email: user.email } });
    const first = t.lastEmail(user.email, 'PASSWORD_RESET')!.data.token;
    await t.call('post', '/auth/password-reset/request', { body: { email: user.email } });

    expect(t.lastEmail(user.email, 'PASSWORD_RESET')!.data.token).not.toBe(first);
  });
});

// STP TC-INT-004 (SRS §3.1.3 / §2.5): Verify the system degrades gracefully if
// the email delivery service is unavailable (e.g., queued retry or logged
// failure) without blocking the core transaction.
describe('TC-INT-004: email outage does not block the core transaction', () => {
  const failing = {
    'throws synchronously': {
      send() {
        throw new Error('SMTP down');
      },
    },
    'rejects asynchronously': { send: () => Promise.reject(new Error('SMTP down')) },
    'never responds': { send: () => new Promise<void>(() => {}) },
  };

  it.each(Object.entries(failing))('still registers the user when the notifier %s, and logs the failure', async (how, notifier) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = t.appWithNotifier(notifier);
    const email = uniqueEmail();

    const res = await request(app).post('/auth/register').send({ email, password: PASSWORD, displayName: 'Casey' });

    expect(res.status).toBe(201);
    const { rows } = await t.db.query('SELECT 1 FROM auth.users WHERE email = $1', [email]);
    expect(rows).toHaveLength(1);
    if (how !== 'never responds') {
      await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining('EMAIL_VERIFICATION'), expect.any(Error)));
    }
    log.mockRestore();
  });

  it('still accepts a password-reset request when the notifier fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = await t.register();
    const app = t.appWithNotifier(failing['rejects asynchronously']);

    const res = await request(app).post('/auth/password-reset/request').send({ email: user.email });

    expect(res.status).toBe(202);
    log.mockRestore();
  });
});

// STP TC-INT-007 (SRS §3.1.3, JWT Library): Verify access and refresh tokens
// are correctly signed, issued, and verified, including signature, claims,
// and expiration checks.
describe('TC-INT-007: JWT issuance and verification (claims and expiration)', () => {
  it('issues access tokens with exactly the §2 claims and a 15-minute lifetime', async () => {
    const user = await t.newUser();

    const claims = jwt.decode(user.accessToken) as Record<string, unknown>;

    expect(Object.keys(claims).sort()).toEqual(['email', 'email_verified', 'exp', 'iat', 'iss', 'jti', 'sub', 'token_type']);
    expect(claims).toMatchObject({ sub: user.id, email: user.email, email_verified: false, token_type: 'access', iss: ISSUER });
    expect((claims.exp as number) - (claims.iat as number)).toBe(900);
  });

  it('issues refresh tokens with exactly the §2 claims and a 7-day lifetime, recorded for revocation', async () => {
    const user = await t.newUser();

    const claims = jwt.decode(user.refreshToken) as Record<string, number | string>;

    expect(Object.keys(claims).sort()).toEqual(['exp', 'iat', 'iss', 'jti', 'sub', 'token_type']);
    expect(claims).toMatchObject({ sub: user.id, token_type: 'refresh', iss: ISSUER });
    expect((claims.exp as number) - (claims.iat as number)).toBe(604_800);
    const { rows } = await t.db.query('SELECT user_id, revoked_at FROM auth.refresh_tokens WHERE jti = $1', [claims.jti]);
    expect(rows).toEqual([{ user_id: user.id, revoked_at: null }]);
  });

  it('gives every token a unique jti', async () => {
    const user = await t.register();
    const a = await t.login(user);
    const b = await t.login(user);

    const jtis = [a.accessToken, a.refreshToken, b.accessToken, b.refreshToken].map((tok) => (jwt.decode(tok) as { jti: string }).jti);

    expect(new Set(jtis).size).toBe(4);
  });

  it('rejects an expired access token with TOKEN_EXPIRED', async () => {
    const user = await t.register();
    const expired = forgeAccessToken(user.id, { claims: { iat: now() - 1000, exp: now() - 100 } });

    const res = await t.call('get', '/auth/profile', { token: expired });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('rejects an expired refresh token with TOKEN_EXPIRED', async () => {
    const user = await t.register();
    const expired = jwt.sign(
      { sub: user.id, token_type: 'refresh', iss: ISSUER, jti: randomUUID(), iat: now() - 1000, exp: now() - 100 },
      testKeys.privateKey,
      { algorithm: 'RS256' },
    );

    const res = await t.call('post', '/auth/refresh', { body: { refreshToken: expired } });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('rejects a refresh token used as an access token (token_type check)', async () => {
    const user = await t.newUser();

    const res = await t.call('get', '/auth/profile', { token: user.refreshToken });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });

  it('rejects an access token used as a refresh token (token_type check)', async () => {
    const user = await t.newUser();

    const res = await t.call('post', '/auth/refresh', { body: { refreshToken: user.accessToken } });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });

  it('rejects a token from a different issuer', async () => {
    const user = await t.register();

    const res = await t.call('get', '/auth/profile', { token: forgeAccessToken(user.id, { claims: { iss: 'someone-else' } }) });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });

  it('rejects a token whose payload was altered after signing', async () => {
    const alice = await t.newUser();
    const bob = await t.register();
    const [header, payload, signature] = alice.accessToken.split('.');
    const altered = { ...JSON.parse(Buffer.from(payload!, 'base64url').toString()), sub: bob.id };

    const res = await t.call('get', '/auth/profile', { token: `${header}.${b64url(altered)}.${signature}` });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });
});

// STP TC-INT-008 (SRS §3.1.3 / §3.4, PostgreSQL / Docker): Verify the
// application connects to the containerized PostgreSQL instance and
// reconnects gracefully after a transient connectivity loss.
//
// Here: the service degrades and recovers with its database. That the shared
// connection pool survives the server dropping its connections is tested in
// packages/shared/test/db.test.ts.
describe('TC-INT-008: PostgreSQL connectivity and reconnection', () => {
  it('reports ready when connected', async () => {
    const res = await t.call('get', '/ready');

    expect(res.status).toBe(200);
    expect(res.text).toBe('up');
  });

  it('degrades while the database is unreachable and recovers when it returns', async () => {
    const user = await t.register();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The real database behind a switch that makes every query fail like a
    // lost connection.
    let connected = true;
    const flaky = {
      query: (text: string, values?: unknown[]) =>
        connected ? t.db.query(text, values) : Promise.reject(new Error('Connection terminated unexpectedly')),
    };
    const app = createApp(flaky, { config: testConfig, notifier: { send() {} } });
    const login = () => request(app).post('/auth/login').send({ email: user.email, password: user.password });

    connected = false;
    expect((await request(app).get('/ready')).status).toBe(503);
    const down = await login();
    expect(down.status).toBe(500);
    expect(down.body.error.code).toBe('INTERNAL_ERROR');

    connected = true;
    expect((await request(app).get('/ready')).status).toBe(200);
    expect((await login()).status).toBe(200);
    log.mockRestore();
  });
});

// STP TC-SEC-001 (SRS §3.6.3): Verify JWTs are signed with a strong, securely
// stored secret/key pair, carry a limited expiration, and are renewable via
// refresh token.
//
// Limited expiration is checked in TC-INT-007 and renewal in TC-ACC-010; this
// block covers the signing key.
describe('TC-SEC-001: JWTs are signed with the Auth Service key pair', () => {
  it('signs with RS256 (asymmetric), not a shared secret', async () => {
    const user = await t.newUser();

    for (const token of [user.accessToken, user.refreshToken]) {
      expect(jwt.decode(token, { complete: true })?.header).toMatchObject({ alg: 'RS256', typ: 'JWT' });
    }
  });

  it('rejects a well-formed token signed with a different private key', async () => {
    const user = await t.register();
    const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

    const res = await t.call('get', '/auth/profile', { token: forgeAccessToken(user.id, { key: otherKey }) });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });

  it('rejects an unsigned token (alg "none")', async () => {
    const user = await t.register();
    const unsigned = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({
      sub: user.id,
      token_type: 'access',
      iss: ISSUER,
      jti: randomUUID(),
      exp: now() + 600,
    })}.`;

    const res = await t.call('get', '/auth/profile', { token: unsigned });

    expect(res.status).toBe(401);
  });

  it('rejects an HS256 token "signed" with the public key (algorithm confusion)', async () => {
    const user = await t.register();
    const header = b64url({ alg: 'HS256', typ: 'JWT' });
    const payload = b64url({ sub: user.id, token_type: 'access', iss: ISSUER, jti: randomUUID(), exp: now() + 600 });
    const signature = createHmac('sha256', testKeys.publicKey).update(`${header}.${payload}`).digest('base64url');

    const res = await t.call('get', '/auth/profile', { token: `${header}.${payload}.${signature}` });

    expect(res.status).toBe(401);
  });
});

// STP TC-SEC-002 (SRS §3.6.3): Verify passwords are never stored in plain text
// and only a salted cryptographic hash is persisted.
describe('TC-SEC-002: only salted password hashes are stored', () => {
  it('stores a bcrypt hash, not the password', async () => {
    const user = await t.register();

    const { rows } = await t.db.query<{ password_hash: string }>('SELECT password_hash FROM auth.users WHERE id = $1', [user.id]);

    expect(rows[0]!.password_hash).toMatch(/^\$2[aby]\$\d\d\$/);
    expect(rows[0]!.password_hash).not.toContain(user.password);
  });

  it('salts each hash: the same password gives different hashes', async () => {
    const a = await t.register();
    const b = await t.register();

    const { rows } = await t.db.query<{ password_hash: string }>('SELECT password_hash FROM auth.users WHERE id = ANY($1::uuid[])', [[a.id, b.id]]);

    expect(rows[0]!.password_hash).not.toBe(rows[1]!.password_hash);
  });

  it('stores the new password hashed after a reset', async () => {
    const user = await t.register();
    await t.call('post', '/auth/password-reset/request', { body: { email: user.email } });
    const token = t.lastEmail(user.email, 'PASSWORD_RESET')!.data.token;
    await t.call('post', '/auth/password-reset/confirm', { body: { token, newPassword: 'N3w!Passw0rd' } });

    const { rows } = await t.db.query<{ password_hash: string }>('SELECT password_hash FROM auth.users WHERE id = $1', [user.id]);

    expect(rows[0]!.password_hash).toMatch(/^\$2[aby]\$/);
    expect(rows[0]!.password_hash).not.toContain('N3w!Passw0rd');
  });

  it('never returns the password or its hash', async () => {
    const user = await t.register();
    const login = await t.call('post', '/auth/login', { body: { email: user.email, password: user.password } });
    const profile = await t.call('get', '/auth/profile', { token: login.body.accessToken });

    for (const res of [login, profile]) {
      expect(res.text).not.toContain(user.password);
      expect(res.text).not.toMatch(/\$2[aby]\$|password_?hash/i);
    }
  });
});

// STP TC-SEC-005 (SRS §3.6.3): Verify server-side input validation and
// sanitization mitigate SQL injection and cross-site scripting attempts.
describe('TC-SEC-005: SQL injection and XSS inputs are handled safely', () => {
  it.each(["' OR '1'='1", "' OR 1=1 --", "admin'--", '"; DROP TABLE auth.users; --'])(
    'rejects SQL injection %j at login as ordinary bad credentials',
    async (payload) => {
      const user = await t.register();

      for (const body of [
        { email: payload, password: payload },
        { email: user.email, password: payload },
      ]) {
        const res = await t.call('post', '/auth/login', { body });
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
      }
    },
  );

  it('stores SQL in a text field literally, without executing it', async () => {
    const displayName = "Robert'); DROP TABLE auth.users; --";

    const user = await t.register({ displayName });

    const { rows } = await t.db.query('SELECT display_name FROM auth.users WHERE id = $1', [user.id]);
    expect(rows).toEqual([{ display_name: displayName }]);
  });

  it('returns script content only as JSON data, never as HTML', async () => {
    const displayName = '<script>alert(1)</script>';
    const user = await t.register({ displayName });
    const { accessToken } = await t.login(user);

    const res = await t.call('get', '/auth/profile', { token: accessToken });

    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.body.displayName).toBe(displayName);
  });

  it('rejects an injection attempt in a path parameter', async () => {
    const user = await t.newUser();

    const res = await t.call('put', `/auth/addresses/${encodeURIComponent("' OR '1'='1")}`, {
      token: user.accessToken,
      body: { city: 'x' },
    });

    expect(res.status).toBe(404);
  });

  it.each([
    ['a number where a string belongs', { email: 42, password: PASSWORD, displayName: 'Casey' }],
    ['an object where a string belongs', { email: { $ne: null }, password: PASSWORD, displayName: 'Casey' }],
    ['an array where a string belongs', { email: ['a@example.com'], password: PASSWORD, displayName: 'Casey' }],
  ])('rejects %s', async (_case, body) => {
    const res = await t.call('post', '/auth/register', { body });

    expect(res.status).toBe(400);
    expect(res.body.error.details.fields.email).toBe('must be a string');
  });
});

// STP TC-SEC-006 (SRS §3.6.3): Verify a user cannot access another user's
// cart, profile, orders, or addresses under any authentication state
// (authorization / IDOR checks).
//
// The Auth Service's part: profile and addresses.
describe("TC-SEC-006: users cannot access another user's profile or addresses", () => {
  async function aliceWithAddress() {
    const alice = await t.newUser();
    const address = await t.call('post', '/auth/addresses', { token: alice.accessToken, body: addressBody() });
    return { alice, addressId: address.body.id as string };
  }

  it.each([
    ['update', 'put', (id: string) => `/auth/addresses/${id}`, { city: 'Pwned' }],
    ['delete', 'delete', (id: string) => `/auth/addresses/${id}`, undefined],
    ['read via the internal lookup', 'get', (id: string) => `/internal/addresses/${id}`, undefined],
  ] as const)("forbids another user to %s an address, disclosing nothing about it", async (_action, method, path, body) => {
    const { addressId } = await aliceWithAddress();
    const bob = await t.newUser();

    const res = await t.call(method, path(addressId), { token: bob.accessToken, body });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: { code: 'FORBIDDEN', message: expect.any(String), details: {} } });
    expect(res.text).not.toContain('Main St');
  });

  it("leaves the owner's address untouched after the attempts", async () => {
    const { alice, addressId } = await aliceWithAddress();
    const bob = await t.newUser();
    await t.call('put', `/auth/addresses/${addressId}`, { token: bob.accessToken, body: { city: 'Pwned' } });
    await t.call('delete', `/auth/addresses/${addressId}`, { token: bob.accessToken });

    const list = await t.call('get', '/auth/addresses', { token: alice.accessToken });

    expect(list.body.addresses).toEqual([expect.objectContaining({ id: addressId, city: 'Huntsville' })]);
  });

  it("does not list another user's addresses", async () => {
    await aliceWithAddress();
    const bob = await t.newUser();

    const res = await t.call('get', '/auth/addresses', { token: bob.accessToken });

    expect(res.body).toEqual({ addresses: [] });
  });

  it("scopes the profile to the token's subject", async () => {
    const { alice } = await aliceWithAddress();
    const bob = await t.newUser();

    const profile = await t.call('get', '/auth/profile', { token: bob.accessToken });
    await t.call('put', '/auth/profile', { token: bob.accessToken, body: { displayName: 'Bob' } });

    expect(profile.body.id).toBe(bob.id);
    const aliceProfile = await t.call('get', '/auth/profile', { token: alice.accessToken });
    expect(aliceProfile.body.displayName).toBe(alice.displayName);
  });
});

// STP TC-SEC-007 (SRS §3.6.3): Verify unauthenticated requests to protected
// endpoints are rejected with an appropriate error and no data disclosure.
describe('TC-SEC-007: unauthenticated requests to protected endpoints are rejected', () => {
  const someId = '00000000-0000-4000-8000-000000000000';
  const protectedEndpoints = [
    ['get', '/auth/profile'],
    ['put', '/auth/profile'],
    ['get', '/auth/addresses'],
    ['post', '/auth/addresses'],
    ['put', `/auth/addresses/${someId}`],
    ['delete', `/auth/addresses/${someId}`],
    ['post', '/auth/logout'],
    ['get', `/internal/addresses/${someId}`],
  ] as const;

  it.each(protectedEndpoints)('%s %s without a token returns 401 UNAUTHORIZED and nothing else', async (method, path) => {
    const res = await t.call(method, path, { body: method === 'get' || method === 'delete' ? undefined : {} });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: { code: 'UNAUTHORIZED', message: expect.any(String), details: {} } });
  });

  it.each([
    ['a Basic credential', 'Basic dXNlcjpwYXNz'],
    ['"Bearer" with no token', 'Bearer'],
    ['a token without the Bearer scheme', 'eyJhbGciOiJSUzI1NiJ9.e30.x'],
  ])('rejects an Authorization header with %s', async (_case, header) => {
    const res = await request(t.app).get('/auth/profile').set('Authorization', header);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects a garbage bearer token', async () => {
    const res = await t.call('get', '/auth/profile', { token: 'not.a.jwt' });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });

  it("rejects a validly signed token for an account that doesn't exist", async () => {
    const res = await t.call('get', '/auth/profile', { token: forgeAccessToken(randomUUID()) });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});

// STP TC-REL-001 (SRS §3.6.1): Verify invalid input and internal errors
// produce clear, structured error responses without exposing internal
// implementation details.
describe('TC-REL-001: structured errors without internal details', () => {
  const envelope = (code: string) => ({ error: { code, message: expect.any(String), details: expect.any(Object) } });

  it('reports malformed JSON as VALIDATION_ERROR', async () => {
    const res = await request(t.app).post('/auth/login').set('Content-Type', 'application/json').send('{"email":');

    expect(res.status).toBe(400);
    expect(res.body).toEqual(envelope('VALIDATION_ERROR'));
    expect(res.text).not.toMatch(/SyntaxError|at JSON\.parse|node_modules/);
  });

  it('reports a non-JSON body as VALIDATION_ERROR', async () => {
    const res = await request(t.app).post('/auth/login').set('Content-Type', 'text/plain').send('email=a');

    expect(res.status).toBe(400);
    expect(res.body).toEqual(envelope('VALIDATION_ERROR'));
  });

  it('names each invalid field', async () => {
    const user = await t.newUser();

    const profile = await t.call('put', '/auth/profile', { token: user.accessToken, body: { displayName: '', contactPhone: 'call me' } });
    const address = await t.call('post', '/auth/addresses', {
      token: user.accessToken,
      body: addressBody({ country: 'USA', postalCode: undefined }),
    });
    const reset = await t.call('post', '/auth/password-reset/request', { body: { email: 'nope' } });

    expect(profile.body.error.details.fields).toEqual({
      displayName: 'must not be empty',
      contactPhone: expect.stringContaining('phone number'),
    });
    expect(address.body.error.details.fields).toEqual({
      postalCode: 'is required',
      country: expect.stringContaining('ISO 3166-1 alpha-2'),
    });
    expect(reset.body.error.details.fields).toEqual({ email: 'must be a valid email address' });
  });

  it('reports a database failure as a bare INTERNAL_ERROR', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createApp(dbDown(), { config: testConfig, notifier: { send() {} } });

    const res = await request(app).post('/auth/login').send({ email: uniqueEmail(), password: PASSWORD });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.', details: {} } });
    expect(res.text).not.toMatch(/ECONNREFUSED|Error:|\.ts:\d/);
    // The details go to the log instead.
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

// STP TC-DB-001 (SRS §3.4): Verify foreign-key referential integrity is
// enforced across Users, Addresses, Categories, Products, Carts, Orders, and
// related tables.
//
// The Auth Service's part: the auth schema (users, addresses, and the token
// and session tables that reference users).
describe('TC-DB-001: referential integrity in the auth schema', () => {
  it.each([
    ['addresses', "INSERT INTO auth.addresses (user_id, line1, city, region, postal_code, country) VALUES ($1, 'x', 'x', 'x', 'x', 'US')"],
    ['email_verification_tokens', "INSERT INTO auth.email_verification_tokens (token, user_id, expires_at) VALUES ('t', $1, now())"],
    ['password_reset_tokens', "INSERT INTO auth.password_reset_tokens (token, user_id, expires_at) VALUES ('t', $1, now())"],
    ['refresh_tokens', 'INSERT INTO auth.refresh_tokens (jti, user_id, issued_at, expires_at) VALUES (gen_random_uuid(), $1, now(), now())'],
  ])('refuses a %s row for a user that does not exist', async (_table, sql) => {
    await expect(t.db.query(sql, [randomUUID()])).rejects.toMatchObject({ code: '23503' }); // foreign_key_violation
  });

  it("removes a deleted user's addresses, tokens, and sessions with them", async () => {
    const user = await t.newUser();
    await t.call('post', '/auth/addresses', { token: user.accessToken, body: addressBody() });
    await t.call('post', '/auth/password-reset/request', { body: { email: user.email } });

    await t.db.query('DELETE FROM auth.users WHERE id = $1', [user.id]);

    for (const table of ['addresses', 'email_verification_tokens', 'password_reset_tokens', 'refresh_tokens']) {
      const { rows } = await t.db.query(`SELECT 1 FROM auth.${table} WHERE user_id = $1`, [user.id]);
      expect(rows, table).toHaveLength(0);
    }
  });

  it('enforces unique emails at the database level', async () => {
    const user = await t.register();

    await expect(
      t.db.query("INSERT INTO auth.users (email, password_hash, display_name) VALUES ($1, 'x', 'x')", [user.email]),
    ).rejects.toMatchObject({ code: '23505' }); // unique_violation
  });
});
