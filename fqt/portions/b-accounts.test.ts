import { describe, expect, it } from 'vitest';

import { lit } from '../lib/catalog.ts';
import { customer, emailFor, login, PASSWORD, register, remember, verify } from '../lib/customers.ts';
import { api, expectError, expectStatus } from '../lib/http.ts';
import type { ApiResponse } from '../lib/http.ts';
import { psqlValue, setEnv } from '../lib/kube.ts';
import { authEmails, emailedToken, latestAuthEmail } from '../lib/mail.ts';
import { state, update } from '../lib/state.ts';

// Portion B: Customers Create Accounts (FQT plan Appendix A). C-01 to C-05
// register, verify, log in, recover passwords, and manage profiles and
// addresses. For GUI steps the driver checks the server half (what the GUI's
// request gets back); the tester checks the screen.

const email = (label: string) => emailFor(label);
const C02_PASSWORD = 'Fq1!wxyz'; // exactly 8 characters (B-10)
const NEW_PASSWORD = 'Fqt!Reset2026';

function registerRaw(body: Record<string, unknown>): Promise<ApiResponse> {
  return api('POST', '/auth/register', { body });
}

function payload(e: string, extra: Record<string, unknown> = {}) {
  return { email: e, password: PASSWORD, displayName: 'Valid Name', ...extra };
}

/** The JWT's header and claims, unverified. */
function decode(jwt: string): { header: Record<string, unknown>; claims: Record<string, unknown> } {
  const [h, c] = jwt.split('.');
  return { header: JSON.parse(Buffer.from(h!, 'base64url').toString()), claims: JSON.parse(Buffer.from(c!, 'base64url').toString()) };
}

const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));

function noAccount(e: string): void {
  expect(psqlValue(`SELECT count(*) FROM auth.users WHERE lower(email) = lower(${lit(e)});`)).toBe('0');
}

describe('Portion B: Customers Create Accounts', () => {
  // ------------------------------------------------------------ registration
  it('B-1  C-01 registers → 201, emailVerified false', async () => {
    const user = await register(email('C-01'), PASSWORD, 'Customer C-01');
    expect(user.emailVerified).toBe(false);
    remember('C-01', { email: email('C-01'), password: PASSWORD, displayName: 'Customer C-01', id: user.id });
  });

  it('B-2  Auth log → EMAIL_VERIFICATION with a token, addressed to C-01', async () => {
    const mail = await latestAuthEmail(email('C-01'), 'EMAIL_VERIFICATION');
    expect(mail?.data.token).toMatch(/^[A-Za-z0-9_-]{20,}$/);
  });

  it.each([
    ['B-3 ', 'blank email', { email: '' }],
    ['B-4 ', 'blank password', { password: '' }],
    ['B-5 ', 'blank display name', { displayName: '' }],
    ['B-6 ', '101-character display name', { displayName: 'x'.repeat(101) }],
  ])('%s sign up with %s → 400 VALIDATION_ERROR, no account', async (_id, _what, override) => {
    const e = email(`b-blank-${Object.keys(override)[0]}`);
    expectError(await registerRaw(payload(e, override)), 400, 'VALIDATION_ERROR');
    noAccount(e);
  });

  it('B-7  sign up with "c01@" and "c01.example.com" → 400 for each', async () => {
    for (const bad of ['c01@', 'c01.example.com']) expectError(await registerRaw(payload(bad)), 400, 'VALIDATION_ERROR');
  });

  it("B-8  sign up with C-01's email again (other case) → 409 EMAIL_ALREADY_EXISTS", async () => {
    expectError(await registerRaw(payload(email('C-01').toUpperCase())), 409, 'EMAIL_ALREADY_EXISTS');
  });

  it('B-9  7-character password → 400, no account', async () => {
    const e = email('b9');
    expectError(await registerRaw(payload(e, { password: 'Fq1!wxy' })), 400, 'VALIDATION_ERROR');
    noAccount(e);
  });

  it('B-10 C-02 registers with an 8-character password → 201', async () => {
    const user = await register(email('C-02'), C02_PASSWORD, 'Customer C-02');
    remember('C-02', { email: email('C-02'), password: C02_PASSWORD, displayName: 'Customer C-02', id: user.id });
  });

  it.each([
    ['B-11', 'no uppercase letter', 'fqt!pass2026'],
    ['B-12', 'no lowercase letter', 'FQT!PASS2026'],
    ['B-13', 'no numeral', 'Fqt!Password'],
    ['B-14', 'no symbol', 'FqtPass2026'],
  ])('%s password with %s → 400', async (id, _what, password) => {
    const e = email(id);
    expectError(await registerRaw(payload(e, { password })), 400, 'VALIDATION_ERROR');
    noAccount(e);
  });

  it("B-15 password containing the email's local part in another case → 400", async () => {
    const e = email('B-15');
    const local = e.split('@')[0]!;
    expectError(await registerRaw(payload(e, { password: `${local.toUpperCase()}!a1` })), 400, 'VALIDATION_ERROR');
    noAccount(e);
  });

  it('B-16 password containing the display name in another case → 400', async () => {
    const e = email('B-16');
    expectError(await registerRaw(payload(e, { displayName: 'Orchard', password: 'oRCHARD!2026x' })), 400, 'VALIDATION_ERROR');
    noAccount(e);
  });

  // ------------------------------------------------------------ verification
  it('B-17 C-01 logs in before verifying → 200, emailVerified false', async () => {
    const res = await api('POST', '/auth/login', { body: { email: email('C-01'), password: PASSWORD } });
    expectStatus(res, 200);
    expect(res.body.user.emailVerified).toBe(false);
  });

  it('B-18 GET /auth/profile as unverified C-01 → 403 EMAIL_NOT_VERIFIED', async () => {
    const tokens = await login(email('C-01'), PASSWORD);
    expectError(await api('GET', '/auth/profile', { as: tokens }), 403, 'EMAIL_NOT_VERIFIED');
  });

  it('B-19 PUT /auth/profile as unverified C-01 → 403, profile unchanged', async () => {
    const tokens = await login(email('C-01'), PASSWORD);
    expectError(await api('PUT', '/auth/profile', { as: tokens, body: { displayName: 'Changed' } }), 403, 'EMAIL_NOT_VERIFIED');
    expect(psqlValue(`SELECT display_name FROM auth.users WHERE id = ${lit(state().customers['C-01']!.id)};`)).toBe('Customer C-01');
  });

  it('B-20 C-01 opens the verification link → verified', async () => {
    await verify(email('C-01'));
  });

  it('B-21 C-01 edits the profile after verifying → saved, emailVerified true', async () => {
    const tokens = await login(email('C-01'), PASSWORD);
    expectStatus(await api('PUT', '/auth/profile', { as: tokens, body: { displayName: 'Customer C-01' } }), 200);
    const profile = await api('GET', '/auth/profile', { as: tokens });
    expectStatus(profile, 200);
    expect(profile.body).toMatchObject({ displayName: 'Customer C-01', emailVerified: true });
  });

  it('B-22 the same verification link again → 410 ONE_TIME_TOKEN_EXPIRED', async () => {
    const token = await emailedToken(email('C-01'), 'EMAIL_VERIFICATION');
    expectError(await api('POST', '/auth/verify', { body: { token } }), 410, 'ONE_TIME_TOKEN_EXPIRED');
  });

  it('B-23 POST /auth/verify with an unknown token → 400 ONE_TIME_TOKEN_INVALID', async () => {
    expectError(await api('POST', '/auth/verify', { body: { token: 'not-a-real-token-0123456789' } }), 400, 'ONE_TIME_TOKEN_INVALID');
  });

  it('B-25 C-03 to C-05 register; C-02 to C-05 verify → all five verified', async () => {
    for (const label of ['C-03', 'C-04', 'C-05']) {
      const user = await register(email(label), PASSWORD, `Customer ${label}`);
      remember(label, { email: email(label), password: PASSWORD, displayName: `Customer ${label}`, id: user.id });
    }
    for (const label of ['C-02', 'C-03', 'C-04', 'C-05']) await verify(email(label));
    for (const label of ['C-01', 'C-02', 'C-03', 'C-04', 'C-05']) {
      expect(psqlValue(`SELECT email_verified FROM auth.users WHERE id = ${lit(state().customers[label]!.id)};`), label).toBe('t');
    }
  });

  // ------------------------------------------------------------ login and tokens
  it('B-26 C-01 logs in → 200 with access and refresh tokens', async () => {
    const res = await api('POST', '/auth/login', { body: { email: email('C-01'), password: PASSWORD } });
    expectStatus(res, 200);
    expect(res.body).toMatchObject({ accessToken: expect.any(String), refreshToken: expect.any(String), tokenType: 'Bearer' });
  });

  it("B-27 C-01's access token → RS256, claims per Auth ICD Table 5-1", async () => {
    const { accessToken } = await login(email('C-01'), PASSWORD);
    const { header, claims } = decode(accessToken);
    expect(header.alg).toBe('RS256');
    expect(claims).toMatchObject({
      sub: state().customers['C-01']!.id,
      email: email('C-01'),
      email_verified: true,
      iss: 'freshcart-auth-service',
      token_type: 'access',
    });
    expect(Number(claims.exp) - Number(claims.iat)).toBe(900);
  });

  it('B-28 POST /auth/refresh with C-01’s refresh token → new access token, no credentials sent', async () => {
    const { refreshToken } = await login(email('C-01'), PASSWORD);
    const res = await api('POST', '/auth/refresh', { body: { refreshToken } });
    expectStatus(res, 200);
    expect(res.body.accessToken).toEqual(expect.any(String));
  });

  it('B-32 C-02 logs in with a wrong password → 401 INVALID_CREDENTIALS', async () => {
    expectError(await api('POST', '/auth/login', { body: { email: email('C-02'), password: 'Wrong!Pass1' } }), 401, 'INVALID_CREDENTIALS');
  });

  it('B-33 login with an unknown email → the same 401 INVALID_CREDENTIALS', async () => {
    const wrongPassword = await api('POST', '/auth/login', { body: { email: email('C-02'), password: 'Wrong!Pass1' } });
    const unknown = await api('POST', '/auth/login', { body: { email: email('nobody'), password: 'Wrong!Pass1' } });
    expectError(unknown, 401, 'INVALID_CREDENTIALS');
    expect(unknown.body).toEqual(wrongPassword.body);
  });

  it('B-34 20 logins of each kind → identical responses, no measurable timing difference', async () => {
    // One wrong password per registered account, so no account reaches the
    // three-failure lockout (C-02 already has two failures from B-32, B-33).
    const accounts: string[] = [];
    for (let i = 0; i < 20; i++) {
      accounts.push(email(`b34-${i}`));
      await register(accounts[i]!, PASSWORD, `Timing ${i}`);
    }
    const times = { wrongPassword: [] as number[], unknownEmail: [] as number[] };
    const bodies = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const a = await api('POST', '/auth/login', { body: { email: accounts[i], password: 'Wrong!Pass1' } });
      const b = await api('POST', '/auth/login', { body: { email: email(`nobody${i}`), password: 'Wrong!Pass1' } });
      for (const r of [a, b]) {
        expect(r.status).toBe(401);
        bodies.add(JSON.stringify(r.body));
      }
      times.wrongPassword.push(a.ms);
      times.unknownEmail.push(b.ms);
    }
    expect(bodies.size).toBe(1);
    const median = (xs: number[]) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)]!;
    const diff = Math.abs(median(times.wrongPassword) - median(times.unknownEmail));
    // Both paths run one bcrypt compare; a gap this small is network noise.
    expect(diff, `median ${median(times.wrongPassword)} ms vs ${median(times.unknownEmail)} ms`).toBeLessThan(
      Math.max(50, median(times.wrongPassword) * 0.25),
    );
  });

  // ------------------------------------------------------------ profile and addresses
  it('B-41 C-02 changes display name and contact phone → saved and shown', async () => {
    const c = await customer('C-02');
    const res = await api('PUT', '/auth/profile', { as: c, body: { displayName: 'Customer C-02 Renamed', contactPhone: '+1 (256) 555-0102' } });
    expectStatus(res, 200);
    expect((await api('GET', '/auth/profile', { as: c })).body).toMatchObject({
      displayName: 'Customer C-02 Renamed',
      contactPhone: '+1 (256) 555-0102',
    });
  });

  it('B-42 PUT /auth/profile with a new email → email unchanged', async () => {
    const c = await customer('C-02');
    await api('PUT', '/auth/profile', { as: c, body: { email: email('c02-changed') } });
    expect((await api('GET', '/auth/profile', { as: c })).body.email).toBe(email('C-02'));
  });

  it('B-43 C-02 enters a malformed phone number → 400 VALIDATION_ERROR, profile unchanged', async () => {
    const c = await customer('C-02');
    expectError(await api('PUT', '/auth/profile', { as: c, body: { contactPhone: 'call me maybe' } }), 400, 'VALIDATION_ERROR');
    expect((await api('GET', '/auth/profile', { as: c })).body.contactPhone).toBe('+1 (256) 555-0102');
  });

  const address = (line1: string) => ({ line1, line2: null, city: 'Huntsville', region: 'AL', postalCode: '35801', country: 'US' });

  it('B-44 C-02 adds two saved addresses → both listed', async () => {
    const c = await customer('C-02');
    const first = await api('POST', '/auth/addresses', { as: c, body: address('1 First St') });
    const second = await api('POST', '/auth/addresses', { as: c, body: address('2 Second St') });
    expectStatus(first, 201);
    expectStatus(second, 201);
    update((s) => {
      s.values['C-02 address 1'] = first.body.id;
      s.values['C-02 address 2'] = second.body.id;
    });
    const list = await api('GET', '/auth/addresses', { as: c });
    expect(list.body.addresses.map((a: { id: string }) => a.id)).toEqual(expect.arrayContaining([first.body.id, second.body.id]));
  });

  it('B-45 C-02 edits one address → saved', async () => {
    const c = await customer('C-02');
    const id = state().values['C-02 address 1']!;
    const res = await api('PUT', `/auth/addresses/${id}`, { as: c, body: { line2: 'Suite 9' } });
    expectStatus(res, 200);
    expect(res.body.line2).toBe('Suite 9');
  });

  it('B-46 C-02 sets the edited address as default → marked default', async () => {
    const c = await customer('C-02');
    const id = state().values['C-02 address 1']!;
    expectStatus(await api('PUT', `/auth/addresses/${id}`, { as: c, body: { isDefault: true } }), 200);
    const list = await api('GET', '/auth/addresses', { as: c });
    expect(list.body.addresses.find((a: { id: string }) => a.id === id).isDefault).toBe(true);
  });

  it('B-47 C-02 deletes the other address → one default address remains', async () => {
    const c = await customer('C-02');
    expectStatus(await api('DELETE', `/auth/addresses/${state().values['C-02 address 2']}`, { as: c }), 204);
    const list = await api('GET', '/auth/addresses', { as: c });
    expect(list.body.addresses).toHaveLength(1);
    expect(list.body.addresses[0]).toMatchObject({ id: state().values['C-02 address 1'], isDefault: true });
    update((s) => {
      s.values['C-02 default address'] = s.values['C-02 address 1']!;
    });
  });

  it("B-48 C-03 updates C-02's address → 403 FORBIDDEN, unchanged", async () => {
    const c3 = await customer('C-03');
    const id = state().values['C-02 default address']!;
    expectError(await api('PUT', `/auth/addresses/${id}`, { as: c3, body: { line1: 'Hijacked' } }), 403, 'FORBIDDEN');
    expect(psqlValue(`SELECT line1 FROM auth.addresses WHERE id = ${lit(id)};`)).toBe('1 First St');
  });

  it("B-49 C-03 deletes C-02's address → 403 FORBIDDEN, unchanged", async () => {
    const c3 = await customer('C-03');
    const id = state().values['C-02 default address']!;
    expectError(await api('DELETE', `/auth/addresses/${id}`, { as: c3 }), 403, 'FORBIDDEN');
    expect(psqlValue(`SELECT count(*) FROM auth.addresses WHERE id = ${lit(id)};`)).toBe('1');
  });

  it('B-50 C-03 updates a nonexistent address → the same 403 as B-48', async () => {
    const c3 = await customer('C-03');
    const other = await api('PUT', `/auth/addresses/${state().values['C-02 default address']}`, { as: c3, body: { line1: 'x' } });
    const missing = await api('PUT', '/auth/addresses/00000000-0000-4000-8000-000000000000', { as: c3, body: { line1: 'x' } });
    expectError(missing, 403, 'FORBIDDEN');
    expect(missing.body).toEqual(other.body);
  });

  // ------------------------------------------------------------ password reset
  let c04OldRefresh = '';

  it('B-51 C-04 uses Forgot password → 202; PASSWORD_RESET with a token logged for C-04', async () => {
    c04OldRefresh = (await login(email('C-04'), PASSWORD)).refreshToken;
    const res = await api('POST', '/auth/password-reset/request', { body: { email: email('C-04') } });
    expectStatus(res, 202);
    expect(await emailedToken(email('C-04'), 'PASSWORD_RESET')).toBeTruthy();
  });

  it('B-52 Forgot password with an unregistered email → identical 202, nothing logged', async () => {
    const known = await api('POST', '/auth/password-reset/request', { body: { email: email('C-04') } });
    const unknown = await api('POST', '/auth/password-reset/request', { body: { email: email('nobody-reset') } });
    expectStatus(unknown, 202);
    expect(unknown.body).toEqual(known.body);
    await new Promise((r) => setTimeout(r, 1_000));
    expect(authEmails().some((e) => e.to === email('nobody-reset'))).toBe(false);
  });

  it('B-53 reset link with a password that breaks the policy → 400', async () => {
    const token = await emailedToken(email('C-04'), 'PASSWORD_RESET');
    expectError(await api('POST', '/auth/password-reset/confirm', { body: { token, newPassword: 'weak' } }), 400, 'VALIDATION_ERROR');
  });

  it('B-54 reset link with a compliant password → password changed', async () => {
    const token = await emailedToken(email('C-04'), 'PASSWORD_RESET');
    expectStatus(await api('POST', '/auth/password-reset/confirm', { body: { token, newPassword: NEW_PASSWORD } }), 200);
    update((s) => {
      s.customers['C-04']!.password = NEW_PASSWORD;
    });
  });

  it('B-55 C-04 logs in with the old password → 401', async () => {
    expectError(await api('POST', '/auth/login', { body: { email: email('C-04'), password: PASSWORD } }), 401, 'INVALID_CREDENTIALS');
  });

  it('B-56 C-04 logs in with the new password → 200', async () => {
    await login(email('C-04'), NEW_PASSWORD);
  });

  it('B-57 refresh with a token C-04 held before the reset → 401 (revoked)', async () => {
    expectStatus(await api('POST', '/auth/refresh', { body: { refreshToken: c04OldRefresh } }), 401);
  });

  it('B-58 the same reset link again → 410 ONE_TIME_TOKEN_EXPIRED', async () => {
    const token = await emailedToken(email('C-04'), 'PASSWORD_RESET');
    expectError(await api('POST', '/auth/password-reset/confirm', { body: { token, newPassword: 'Fqt!Again2026' } }), 410, 'ONE_TIME_TOKEN_EXPIRED');
  });

  it('B-60 reset confirm with an unknown token → 400 ONE_TIME_TOKEN_INVALID', async () => {
    expectError(
      await api('POST', '/auth/password-reset/confirm', { body: { token: 'not-a-real-token-0123456789', newPassword: NEW_PASSWORD } }),
      400,
      'ONE_TIME_TOKEN_INVALID',
    );
  });

  // ------------------------------------------------------------ logout
  let c03Refresh = '';

  it('B-61 C-03 logs out → 204', async () => {
    const c3 = await customer('C-03');
    c03Refresh = c3.refreshToken;
    expectStatus(await api('POST', '/auth/logout', { as: c3, body: { refreshToken: c3.refreshToken } }), 204);
  });

  it("B-62 refresh with C-03's revoked token → 401 TOKEN_INVALID", async () => {
    expectError(await api('POST', '/auth/refresh', { body: { refreshToken: c03Refresh } }), 401, 'TOKEN_INVALID');
  });

  it("B-63 C-03 logs out with C-02's refresh token → 401 TOKEN_INVALID", async () => {
    const c3 = await customer('C-03');
    const c2 = await customer('C-02');
    expectError(await api('POST', '/auth/logout', { as: c3, body: { refreshToken: c2.refreshToken } }), 401, 'TOKEN_INVALID');
  });

  // ------------------------------------------------------------ lifetimes and
  // lockout These need short lifetimes, so Auth restarts once with all of them
  // shortened (fqt/README.md, "Settings the run changes") and once more to
  // restore the defaults.
  describe('with short token lifetimes and lockout (Auth restarted once)', () => {
    const SHORT = {
      ACCESS_TOKEN_TTL_SECONDS: '5',
      REFRESH_TOKEN_TTL_SECONDS: '12',
      EMAIL_VERIFICATION_TTL_SECONDS: '5',
      PASSWORD_RESET_TTL_SECONDS: '5',
      LOCKOUT_SECONDS: '15',
    };
    const RESTORE = Object.fromEntries(Object.keys(SHORT).map((k) => [k, null]));

    it('B-24 (setup) Auth restarted with short lifetimes', () => {
      setEnv('auth', SHORT);
    });

    it('B-24 verification link opened after its lifetime → 410 ONE_TIME_TOKEN_EXPIRED', async () => {
      const e = email('X-01');
      await register(e, PASSWORD, 'Throwaway X-01');
      const token = await emailedToken(e, 'EMAIL_VERIFICATION');
      await sleep(6);
      expectError(await api('POST', '/auth/verify', { body: { token } }), 410, 'ONE_TIME_TOKEN_EXPIRED');
    });

    let refreshToken = '';
    it('B-29 access token used past its lifetime → 401 TOKEN_EXPIRED', async () => {
      const tokens = await login(email('C-01'), PASSWORD);
      refreshToken = tokens.refreshToken;
      expectStatus(await api('GET', '/auth/profile', { as: tokens }), 200);
      await sleep(6);
      expectError(await api('GET', '/auth/profile', { as: tokens }), 401, 'TOKEN_EXPIRED');
    });

    it('B-30 after the access token expires, refresh → new token, no password needed', async () => {
      const res = await api('POST', '/auth/refresh', { body: { refreshToken } });
      expectStatus(res, 200);
      expectStatus(await api('GET', '/auth/profile', { as: { accessToken: res.body.accessToken } }), 200);
    });

    it('B-31 refresh token used past its lifetime → 401 TOKEN_EXPIRED', async () => {
      await sleep(12);
      expectError(await api('POST', '/auth/refresh', { body: { refreshToken } }), 401, 'TOKEN_EXPIRED');
    });

    it('B-59 reset token used past its lifetime → 410 ONE_TIME_TOKEN_EXPIRED', async () => {
      expectStatus(await api('POST', '/auth/password-reset/request', { body: { email: email('C-04') } }), 202);
      await sleep(1);
      const token = await emailedToken(email('C-04'), 'PASSWORD_RESET');
      await sleep(6);
      expectError(await api('POST', '/auth/password-reset/confirm', { body: { token, newPassword: 'Fqt!Late2026' } }), 410, 'ONE_TIME_TOKEN_EXPIRED');
    });

    const c05 = () => ({ email: email('C-05'), password: PASSWORD });

    it('B-35 three failed C-05 logins from 3 IPs → account locked: next attempt 423 ACCOUNT_LOCKED', async () => {
      for (const ip of ['203.0.113.11', '203.0.113.12', '203.0.113.13']) {
        expectError(await api('POST', '/auth/login', { body: { ...c05(), password: 'Wrong!Pass1' }, clientIp: ip }), 401, 'INVALID_CREDENTIALS');
      }
      expectError(await api('POST', '/auth/login', { body: { ...c05(), password: 'Wrong!Pass1' } }), 423, 'ACCOUNT_LOCKED');
    });

    it('B-36 C-05 with the correct password during the cool-down → 423', async () => {
      expectError(await api('POST', '/auth/login', { body: c05() }), 423, 'ACCOUNT_LOCKED');
    });

    it('B-37 C-05 after the cool-down → logged in', async () => {
      await sleep(16);
      expectStatus(await api('POST', '/auth/login', { body: c05() }), 200);
    });

    const LOCKED_IP = '203.0.113.20';
    it('B-38 three failed logins from one IP across accounts → that IP gets 423', async () => {
      for (const label of ['ip-a', 'ip-b', 'ip-c']) {
        await api('POST', '/auth/login', { body: { email: email(label), password: 'Wrong!Pass1' }, clientIp: LOCKED_IP });
      }
      expectError(await api('POST', '/auth/login', { body: c05(), clientIp: LOCKED_IP }), 423, 'ACCOUNT_LOCKED');
    });

    it('B-39 login from a second IP during the cool-down → succeeds', async () => {
      expectStatus(await api('POST', '/auth/login', { body: c05(), clientIp: '203.0.113.21' }), 200);
    });

    it('B-40 after the cool-down: success, then one failure from the first IP → 401, not 423', async () => {
      await sleep(16);
      expectStatus(await api('POST', '/auth/login', { body: c05(), clientIp: LOCKED_IP }), 200);
      expectError(await api('POST', '/auth/login', { body: { ...c05(), password: 'Wrong!Pass1' }, clientIp: LOCKED_IP }), 401, 'INVALID_CREDENTIALS');
    });

    it('B-24 (teardown) Auth restored to the default lifetimes', () => {
      setEnv('auth', RESTORE);
    });
  });
});
