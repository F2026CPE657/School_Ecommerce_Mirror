import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS, FQT_DIR, resultsDir } from '../lib/config.ts';
import { createProduct, lit, namedProduct, SAMPLE, setPrice } from '../lib/catalog.ts';
import { addToCart, checkout, newGuest, orderRecord, withFailingWrite } from '../lib/checkout.ts';
import { customer, login, PASSWORD } from '../lib/customers.ts';
import type { Customer } from '../lib/customers.ts';
import { api, expectError, expectStatus, internal } from '../lib/http.ts';
import type { ApiResponse, Caller } from '../lib/http.ts';
import { clusterNow, databaseLogs, kubectl, logs, psql, psqlValue, scale, setEnv } from '../lib/kube.ts';
import { orderEmails } from '../lib/mail.ts';
import { restoreDefaults, statementLogging } from '../lib/settings.ts';
import { state, update } from '../lib/state.ts';

// Portion G: Security and Data Integrity (FQT plan Appendix A). Customers can't
// reach each other's data; tokens, internal routes, passwords, and card data
// are protected; the database keeps its integrity rules. Runs with Auth's
// production setting (one-time tokens hidden). The Gateway's rate limit goes
// back to its default only for G-24, which runs last: at 100 requests a minute
// the other steps here would be throttled.

const REPO = join(FQT_DIR, '..');
const NO_SUCH_ID = '00000000-0000-4000-8000-000000000000';
const SERVICE_LOGS = ['gateway', 'auth', 'product-search', 'cart', 'checkout'];

/** Passwords portion B used (b-accounts.test.ts) and the GUI test cards (FQT plan Appendix B). */
const B_PASSWORDS = [PASSWORD, 'Fq1!wxyz', 'Fqt!Reset2026'];
const CARD_NUMBERS = ['4242424242424242', '5454545454545454', '4000000000009995', '4000000000000069', '4000000000000002', '4000000000000119'];

const SQL_INJECTION = "x'); DROP TABLE users; --";
const SCRIPT = '<script>alert("fqt")</script>';

const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));

/** Every service's log (and the Gateway's) as one string. */
function allLogs(): string {
  return SERVICE_LOGS.map((s) => logs(s)).join('\n');
}

/** Runs SQL that must fail; returns psql's error message. */
function rejected(sql: string): string {
  try {
    psql(sql);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error(`expected the database to reject: ${sql}`);
}

/** The JWT's claims, unverified. */
function claimsOf(jwt: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString());
}

/** An RS256 JWT with these claims, signed with `privateKey`. */
function signJwt(claims: Record<string, unknown>, privateKey: string): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const data = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc(claims)}`;
  return `${data}.${createSign('RSA-SHA256').update(data).sign(privateKey).toString('base64url')}`;
}

/** The protected call each token-checking service makes for G-9 to G-12. */
const TOKEN_CHECKS: { service: string; path: string }[] = [
  { service: 'auth', path: '/auth/profile' },
  { service: 'cart', path: '/cart' },
  { service: 'checkout', path: '/orders' },
];

async function expectEveryService401(token: string): Promise<void> {
  for (const { service, path } of TOKEN_CHECKS) {
    const res = await api('GET', path, { as: { accessToken: token } });
    expect(res.status, `${service} ${path}: ${JSON.stringify(res.body)}`).toBe(401);
  }
}

/** Checkout log lines for payment-gateway calls since `since`: `{ at, op, ms }`. */
function gatewayCalls(since: string): { at: number; op: string; ms: number }[] {
  const out: { at: number; op: string; ms: number }[] = [];
  for (const line of logs('checkout', since).split('\n')) {
    const m = /^(\S+) checkout: payment gateway (\S+) took ([\d.]+) ms/.exec(line);
    if (m) out.push({ at: Date.parse(m[1]!), op: m[2]!, ms: Number(m[3]) });
  }
  return out;
}

/** Statement-log lines from services (extended protocol: "execute ..."), with their times. */
function executedStatements(since?: string): { at: number; sql: string }[] {
  const out: { at: number; sql: string }[] = [];
  for (const line of databaseLogs(since).split('\n')) {
    const m = /^(\S+) .*LOG:\s+execute [^:]*: (.*)$/.exec(line);
    if (m) out.push({ at: Date.parse(m[1]!), sql: m[2]! });
  }
  return out;
}

/** The schema each service owns (SDD §2.3); its unqualified statements write there. */
const OWN_SCHEMA: Record<string, string> = { auth: 'auth', 'product-search': 'search', cart: 'cart', checkout: 'checkout' };

/**
 * Runs `work` with the client's address in the statement log's prefix, and
 * returns the writes it caused, each with the service whose pod sent it
 * (every service connects as the same database user, so the address is the
 * only way to tell them apart) and the schema it names, if any.
 */
async function attributedWrites(work: () => Promise<void>): Promise<{ service: string; schema: string | null; sql: string }[]> {
  statementLogging(true);
  psql("ALTER SYSTEM SET log_line_prefix = '%m [%p] host=%h ';");
  psql('SELECT pg_reload_conf();');
  const since = clusterNow();
  try {
    await work();
  } finally {
    psql('ALTER SYSTEM RESET log_line_prefix;');
    psql('SELECT pg_reload_conf();');
  }
  const pods = JSON.parse(kubectl(['get', 'pods', '-o', 'json'])) as { items: { metadata: { labels?: { app?: string } }; status: { podIP?: string } }[] };
  const serviceAt = new Map(pods.items.map((p) => [p.status.podIP ?? '', p.metadata.labels?.app ?? 'unknown']));
  // A multi-line statement continues on lines that start (after kubectl's
  // timestamp) with a tab; join them so the whole statement is checked.
  const joined: string[] = [];
  for (const line of databaseLogs(since).split('\n')) {
    if (/^\S+ \t/.test(line) && joined.length) joined[joined.length - 1] += ' ' + line.replace(/^\S+ \t/, '').trim();
    else joined.push(line);
  }
  const out: { service: string; schema: string | null; sql: string }[] = [];
  for (const line of joined) {
    const m = /host=(\S+) .*LOG:\s+execute [^:]*: (.*)$/.exec(line);
    if (!m) continue;
    // A write can sit inside a WITH (e.g. Auth's address INSERT); look at every target.
    const targets = [...m[2]!.matchAll(/\b(?:INSERT INTO|UPDATE|DELETE FROM)\s+(?:(auth|search|cart|checkout)\.)?\w+/gi)];
    const service = serviceAt.get(m[1]!) ?? `unknown (${m[1]})`;
    for (const t of targets) out.push({ service, schema: t[1]?.toLowerCase() ?? null, sql: m[2]! });
  }
  return out;
}

/** A row's timestamp column as epoch ms. */
function epochMs(sql: string): number {
  return Number(psqlValue(sql)) * 1000;
}

/** Number of orders a customer has. */
function orderCount(userId: string): number {
  return Number(psqlValue(`SELECT count(*) FROM checkout.orders WHERE user_id = ${lit(userId)};`));
}

/**
 * Allowance when comparing a log line's time with a database time. The
 * cluster stamps a line when it reads it from the service's output, a few ms
 * after it was written, and more on a busy computer; 200 ms leaves a wide
 * margin while still far below the gaps these steps check.
 */
const LOG_SLACK_MS = 200;

// Fixtures, gathered before Auth goes back to its production setting.
let c1: Customer;
let c2: Customer;
let c3: Customer;
let guest: Caller;
let c1Item = '';
let c1Address = '';
let c1Order = '';

describe('Portion G: Security and Data Integrity', () => {
  beforeAll(async () => {
    [c1, c2, c3] = [await customer('C-01'), await customer('C-02'), await customer('C-03')];
    // C-01's order (placed now if portion E didn't), then a cart line that stays in C-01's cart.
    c1Order = state().orders['C-01'] ?? '';
    if (!c1Order) {
      expectStatus(await addToCart(c1, SAMPLE.bananas, 1), 201);
      const res = await checkout(c1);
      expectStatus(res, 201);
      c1Order = res.body.orderId;
    }
    const cart = await addToCart(c1, SAMPLE.apples, 1);
    expectStatus(cart, 201);
    c1Item = cart.body.items.find((i: { productId: string }) => i.productId === SAMPLE.apples).id;
    const address = await api('POST', '/auth/addresses', {
      as: c1,
      body: { line1: '9 Private Rd', line2: null, city: 'Huntsville', region: 'AL', postalCode: '35801', country: 'US' },
    });
    expectStatus(address, 201);
    c1Address = address.body.id;
    guest = await newGuest(SAMPLE.bananas);
    // Production setting for Auth from here on (one-time tokens hidden again).
    setEnv('auth', DEFAULT_SETTINGS.auth);
  });

  afterAll(() => {
    statementLogging(false);
  });

  // ------------------------------------------------------------ access to other customers' data
  it("G-1  no token: C-01's order and address → 401; C-01's cart line → 403 (an anonymous call gets its own new cart), no data", async () => {
    const order = await api('GET', `/orders/${c1Order}`);
    expectError(order, 401, 'UNAUTHORIZED');
    const address = await api('PUT', `/auth/addresses/${c1Address}`, { body: { line1: 'x' } });
    expectError(address, 401, 'UNAUTHORIZED');
    const line = await api('PATCH', `/cart/items/${c1Item}`, { body: { quantity: 5 } });
    expectError(line, 403, 'FORBIDDEN');
    for (const r of [order, address, line]) expect(JSON.stringify(r.body)).not.toMatch(/Private Rd|Honeycrisp/);
  });

  it("G-2  guest token: C-01's cart line → 403; order and address → 401 (they need a login)", async () => {
    expectError(await api('PATCH', `/cart/items/${c1Item}`, { as: guest, body: { quantity: 5 } }), 403, 'FORBIDDEN');
    expectError(await api('GET', `/orders/${c1Order}`, { as: guest }), 401, 'UNAUTHORIZED');
    expectError(await api('PUT', `/auth/addresses/${c1Address}`, { as: guest, body: { line1: 'x' } }), 401, 'UNAUTHORIZED');
  });

  /** C-03's attempts on each of C-01's resources (or nonexistent ones). */
  async function c3Attempts(ids: { item: string; order: string; address: string }): Promise<ApiResponse[]> {
    return [
      await api('PATCH', `/cart/items/${ids.item}`, { as: c3, body: { quantity: 5 } }),
      await api('DELETE', `/cart/items/${ids.item}`, { as: c3 }),
      await api('GET', `/orders/${ids.order}`, { as: c3 }),
      await api('GET', `/orders/${ids.order}/status`, { as: c3 }),
      await api('PUT', `/auth/addresses/${ids.address}`, { as: c3, body: { line1: 'x' } }),
      await api('DELETE', `/auth/addresses/${ids.address}`, { as: c3 }),
    ];
  }

  it("G-3  C-03 requests C-01's cart line, order, and address → 403 FORBIDDEN for each", async () => {
    for (const r of await c3Attempts({ item: c1Item, order: c1Order, address: c1Address })) expectError(r, 403, 'FORBIDDEN');
    expect(psqlValue(`SELECT line1 FROM auth.addresses WHERE id = ${lit(c1Address)};`)).toBe('9 Private Rd');
    expect(psqlValue(`SELECT quantity FROM cart.cart_items WHERE id = ${lit(c1Item)};`)).toBe('1');
  });

  it('G-4  C-03 requests the same resource types with nonexistent IDs → the same 403 as G-3', async () => {
    const real = await c3Attempts({ item: c1Item, order: c1Order, address: c1Address });
    const missing = await c3Attempts({ item: NO_SUCH_ID, order: NO_SUCH_ID, address: NO_SUCH_ID });
    missing.forEach((r, i) => {
      expectError(r, 403, 'FORBIDDEN');
      expect(r.body).toEqual(real[i]!.body);
    });
  });

  // ------------------------------------------------------------ internal routes
  const INTERNAL: { service: 'auth' | 'cart' | 'product-search' | 'checkout'; method: string; path: () => string }[] = [
    { service: 'auth', method: 'GET', path: () => `/internal/auth/addresses/${c1Address}` },
    { service: 'cart', method: 'GET', path: () => '/internal/carts/current' },
    { service: 'product-search', method: 'GET', path: () => `/internal/products/${SAMPLE.bananas}` },
    { service: 'checkout', method: 'POST', path: () => `/internal/orders/${c1Order}/status` },
  ];

  it('G-5  every /internal/* path through the Gateway → not routed (404 RESOURCE_NOT_FOUND)', async () => {
    for (const r of INTERNAL) {
      const res = await api(r.method, r.path(), { headers: { 'X-Internal-Key': 'guessed' }, body: r.method === 'POST' ? { newStatus: 'PROCESSING' } : undefined });
      expectError(res, 404, 'RESOURCE_NOT_FOUND');
    }
  });

  it('G-6  every internal route with no X-Internal-Key → 401', async () => {
    for (const r of INTERNAL) {
      const res = await internal(r.service, r.method, r.path(), { key: null, as: c1, body: r.method === 'POST' ? { newStatus: 'PROCESSING' } : undefined });
      expectError(res, 401, 'UNAUTHORIZED');
    }
    expect(orderRecord(c1Order)!.status).not.toBe('PROCESSING');
  });

  it('G-7  every internal route with a wrong X-Internal-Key → 401', async () => {
    for (const r of INTERNAL) {
      const res = await internal(r.service, r.method, r.path(), { key: 'wrong-key', as: c1, body: r.method === 'POST' ? { newStatus: 'PROCESSING' } : undefined });
      expectError(res, 401, 'UNAUTHORIZED');
    }
  });

  it('G-8  AUTH-INT-01 with the key but no customer token → 401; CART-INT-01 → 404 CART_NOT_FOUND (it finds no cart without a credential)', async () => {
    expectError(await internal('auth', 'GET', `/internal/auth/addresses/${c1Address}`), 401, 'UNAUTHORIZED');
    const cart = await internal('cart', 'GET', '/internal/carts/current');
    expectError(cart, 404, 'CART_NOT_FOUND');
    expect(JSON.stringify(cart.body)).not.toContain(SAMPLE.apples);
  });

  // ------------------------------------------------------------ tokens
  it('G-9  a token with a forged signature → 401 from Auth, Cart, and Checkout', async () => {
    const { accessToken } = await login(c1.email, c1.password);
    const [h, c, sig] = accessToken.split('.');
    const flipped = (sig![0] === 'A' ? 'B' : 'A') + sig!.slice(1);
    await expectEveryService401(`${h}.${c}.${flipped}`);
  });

  it('G-10 an expired access token → 401 from Auth, Cart, and Checkout', async () => {
    let token = '';
    try {
      setEnv('auth', { ACCESS_TOKEN_TTL_SECONDS: '2' });
      token = (await login(c1.email, c1.password)).accessToken;
    } finally {
      setEnv('auth', { ACCESS_TOKEN_TTL_SECONDS: null });
    }
    // The restore restarts Auth, which takes longer than the 2 s lifetime.
    expect(Number(claimsOf(token).exp) * 1000).toBeLessThan(Date.now());
    await expectEveryService401(token);
  });

  it('G-11 a token signed with a different key → 401 from Auth, Cart, and Checkout', async () => {
    const { accessToken } = await login(c1.email, c1.password);
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    await expectEveryService401(signJwt(claimsOf(accessToken), privateKey));
  });

  it('G-12 a refresh token used as an access token → 401 from Auth, Cart, and Checkout', async () => {
    const { refreshToken } = await login(c1.email, c1.password);
    await expectEveryService401(refreshToken);
  });

  it('G-13 with Auth stopped, Cart and Checkout still accept a valid token and reject a forged one → no call to Auth', async () => {
    const { accessToken } = await login(c1.email, c1.password);
    const [h, c, sig] = accessToken.split('.');
    const forged = `${h}.${c}.${(sig![0] === 'A' ? 'B' : 'A') + sig!.slice(1)}`;
    scale('auth', 0);
    try {
      expectStatus(await api('GET', '/cart', { as: { accessToken } }), 200);
      expectStatus(await api('GET', '/orders', { as: { accessToken } }), 200);
      expect((await api('GET', '/cart', { as: { accessToken: forged } })).status).toBe(401);
      expect((await api('GET', '/orders', { as: { accessToken: forged } })).status).toBe(401);
    } finally {
      scale('auth', 1);
    }
  });

  it('G-14 every pod\'s environment and Secret references → JWT private key only in the auth pod, from auth-signing-key', () => {
    const deployments = JSON.parse(kubectl(['get', 'deployments', '-o', 'json'])) as {
      items: {
        metadata: { name: string };
        spec: { template: { spec: { containers: { env?: { name: string; valueFrom?: { secretKeyRef?: { name: string } } }[]; envFrom?: { secretRef?: { name: string } }[] }[] } } };
      }[];
    };
    const users: string[] = [];
    for (const d of deployments.items) {
      for (const c of d.spec.template.spec.containers) {
        const refs = [...(c.envFrom ?? []).map((e) => e.secretRef?.name), ...(c.env ?? []).map((e) => e.valueFrom?.secretKeyRef?.name)];
        if (refs.includes('auth-signing-key')) users.push(d.metadata.name);
        expect((c.env ?? []).some((e) => e.name === 'JWT_PRIVATE_KEY'), `${d.metadata.name} sets JWT_PRIVATE_KEY directly`).toBe(false);
      }
    }
    expect(users).toEqual(['auth']);
    // The other shared Secrets don't carry it (key names only, never values).
    for (const name of ['service-keys', 'database-credentials']) {
      const keys = kubectl(['get', 'secret', name, '-o', 'go-template={{range $k, $v := .data}}{{$k}} {{end}}']);
      expect(keys.split(' '), name).not.toContain('JWT_PRIVATE_KEY');
    }
    // In the running pods: set in auth, absent everywhere else (prints yes/no only).
    for (const app of ['gateway', 'auth', 'product-search', 'cart', 'checkout']) {
      const has = kubectl(['exec', `deployment/${app}`, '--', 'sh', '-c', 'if [ -n "$JWT_PRIVATE_KEY" ]; then echo yes; else echo no; fi']).trim();
      expect(has, app).toBe(app === 'auth' ? 'yes' : 'no');
    }
  });

  // ------------------------------------------------------------ passwords and card data
  it("G-15 the users table's password column → only salted bcrypt hashes", () => {
    const bad = psqlValue(
      `SELECT count(*) FROM auth.users WHERE password_hash !~ '^\\$2[aby]\\$[0-9]{2}\\$[./A-Za-z0-9]{53}$';`,
    );
    expect(bad).toBe('0');
    expect(Number(psqlValue('SELECT count(*) FROM auth.users;'))).toBeGreaterThan(0);
    // Salted: the same password (portion B's customers share one) never gives the same hash.
    expect(psqlValue('SELECT count(*) - count(DISTINCT password_hash) FROM auth.users;')).toBe('0');
  });

  it("G-16 every service's log → none of portion B's passwords", () => {
    const text = allLogs();
    for (const p of B_PASSWORDS) expect(text.includes(p), 'a portion B password').toBe(false);
  });

  it('G-17 payments and checkout_sessions → no card number or security code; only brand and last 4', () => {
    for (const table of ['checkout.payments', 'checkout.checkout_sessions']) {
      // None of the card numbers the run used, in any column.
      expect(psqlValue(`SELECT count(*) FROM ${table} t WHERE regexp_replace(row_to_json(t)::text, '[ -]', '', 'g') ~ '(${CARD_NUMBERS.join('|')})';`), table).toBe('0');
      // No other card-length number (13 to 19 digits) in the columns a
      // shopper's input can reach. Values the system makes are skipped (ids,
      // times, the amount, token hashes, and the random gateway_reference and
      // summary_version): random hex is sometimes all digits by chance. So are
      // email addresses, which test emails can make from a timestamp.
      const input = `(SELECT jsonb_object_agg(key, value) FROM jsonb_each(to_jsonb(t)) WHERE key !~ '(^id|_id|_hash|_at|^amount|^gateway_reference|^summary_version)$')::text`;
      expect(psqlValue(`SELECT count(*) FROM ${table} t WHERE regexp_replace(${input}, '"[^"]*@[^"]*"', '""', 'g') ~ '[0-9]{13,19}';`), table).toBe('0');
      expect(psqlValue(`SELECT count(*) FROM ${table} t WHERE row_to_json(t)::text ~* '"(cvc|cvv|security_?code|card_?number)"';`), table).toBe('0');
    }
    expect(psqlValue(`SELECT count(*) FROM checkout.payments WHERE card_last4 IS NOT NULL AND card_last4 !~ '^[0-9]{4}$';`)).toBe('0');
  });

  it("G-18 every service's log → none of the card numbers used in portion E", () => {
    const text = allLogs().replace(/[ -]/g, '');
    for (const n of CARD_NUMBERS) expect(text.includes(n), `card ${n.slice(-4)}`).toBe(false);
  });

  // ------------------------------------------------------------ injection and escaping
  it('G-19 SQL-injection payloads in search, display name, address, and guest email → treated as text or rejected, no database error', async () => {
    const before = psqlValue('SELECT count(*) FROM auth.users;');
    const search = await api('GET', `/products?query=${encodeURIComponent(SQL_INJECTION)}`);
    expect([200, 400], JSON.stringify(search.body)).toContain(search.status);
    const profile = await api('PUT', '/auth/profile', { as: c3, body: { displayName: SQL_INJECTION } });
    expectStatus(profile, 200);
    expect(profile.body.displayName).toBe(SQL_INJECTION);
    const address = await api('POST', '/auth/addresses', {
      as: c3,
      body: { line1: SQL_INJECTION, line2: null, city: 'Huntsville', region: 'AL', postalCode: '35801', country: 'US' },
    });
    expectStatus(address, 201);
    expect(address.body.line1).toBe(SQL_INJECTION);
    const g = await newGuest(SAMPLE.bananas);
    expectError(await api('POST', '/checkout/address', { as: g, body: { address: { line1: '1 A St', line2: null, city: 'Huntsville', region: 'AL', postalCode: '35801', country: 'US' }, contactEmail: SQL_INJECTION } }), 400, 'VALIDATION_ERROR');
    expect(psqlValue('SELECT count(*) FROM auth.users;')).toBe(before);
    expect(psqlValue("SELECT to_regclass('auth.users') IS NOT NULL;")).toBe('t');
  });

  it('G-20 script payloads in the same fields → stored and returned as plain JSON text (the browser side is J7.3)', async () => {
    const profile = await api('PUT', '/auth/profile', { as: c3, body: { displayName: SCRIPT } });
    expectStatus(profile, 200);
    expect(profile.headers.get('content-type')).toMatch(/^application\/json/);
    expect((await api('GET', '/auth/profile', { as: c3 })).body.displayName).toBe(SCRIPT);
    const address = await api('POST', '/auth/addresses', {
      as: c3,
      body: { line1: SCRIPT, line2: null, city: 'Huntsville', region: 'AL', postalCode: '35801', country: 'US' },
    });
    expectStatus(address, 201);
    expect(address.body.line1).toBe(SCRIPT);
    expect([200, 400]).toContain((await api('GET', `/products?query=${encodeURIComponent(SCRIPT)}`)).status);
    // Put C-03's name back for later steps' readability.
    await api('PUT', '/auth/profile', { as: c3, body: { displayName: 'Customer C-03' } });
  });

  it('G-21 email log lines for an order with a script payload → payload appears only as data (the stub renders no body)', async () => {
    const product = createProduct({ name: `FQT ${SCRIPT}`, price: '1.00', inventory: 10 });
    expectStatus(await addToCart(c3, product, 1), 201);
    const res = await checkout(c3);
    expectStatus(res, 201);
    await sleep(1);
    const emails = orderEmails().filter((e) => e.orderId === res.body.orderId);
    expect(emails.map((e) => e.template)).toContain('ORDER_CONFIRMATION');
    expect(logs('checkout')).not.toContain('<script>');
  });

  // ------------------------------------------------------------ guest tokens
  let guestTokens: string[] = [];

  it('G-22 1,000 guest session tokens → all unique and unpredictable (256-bit, URL-safe)', async () => {
    guestTokens = [];
    for (let batch = 0; batch < 50; batch++) {
      const res = await Promise.all(Array.from({ length: 20 }, () => api('GET', '/cart')));
      for (const r of res) guestTokens.push(r.headers.get('x-cart-session-token') ?? '');
    }
    expect(guestTokens.filter((t) => t === '')).toHaveLength(0);
    expect(new Set(guestTokens).size).toBe(1000);
    for (const t of guestTokens) expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // No shared prefix beyond chance: first 6 characters are almost all different.
    expect(new Set(guestTokens.map((t) => t.slice(0, 6))).size).toBeGreaterThan(990);
  });

  it('G-23 service logs and URLs → no guest token appears', () => {
    const text = allLogs();
    for (const t of [guest.cartToken!, ...guestTokens.slice(0, 100)]) expect(text.includes(t), 'a guest token in a log').toBe(false);
    // The driver never puts it in a URL; the evidence file records every URL called.
    const evidence = readFileSync(join(resultsDir(), 'evidence.jsonl'), 'utf8');
    const urls = evidence.split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { request?: { url?: string } }).request?.url ?? '');
    expect(urls.filter((u) => u.includes(guest.cartToken!))).toEqual([]);
  });

  // ------------------------------------------------------------ error handling
  it('G-25 invalid input to each service → structured error envelope, no stack trace or database text', async () => {
    const responses = [
      await api('POST', '/auth/register', { body: { email: 'not-an-email' } }),
      await api('GET', '/products?pageSize=0'),
      await api('POST', '/cart/items', { body: { productId: 'not-a-uuid', quantity: 1 } }),
      await api('POST', '/checkout/address', { as: c1, body: { address: 'nowhere' } }),
      await api('GET', '/orders?page=abc', { as: c1 }),
    ];
    for (const r of responses) {
      expectError(r, 400, 'VALIDATION_ERROR');
      expect(JSON.stringify(r.body)).not.toMatch(/\bat \S+:\d+|stack|node_modules|SELECT|INSERT|relation|syntax error|pg_/i);
    }
  });

  it('G-26 an internal error in Auth, Cart, and Checkout → 500 INTERNAL_ERROR, generic message, no database text', async () => {
    const checks: { table: string; event: 'INSERT' | 'UPDATE' | 'DELETE'; call: () => Promise<ApiResponse> }[] = [
      {
        table: 'auth.addresses',
        event: 'INSERT',
        call: () => api('POST', '/auth/addresses', { as: c3, body: { line1: '1 Error St', line2: null, city: 'Huntsville', region: 'AL', postalCode: '35801', country: 'US' } }),
      },
      { table: 'cart.cart_items', event: 'INSERT', call: () => addToCart(c3, SAMPLE.milk, 1) },
      {
        table: 'checkout.orders',
        event: 'INSERT',
        call: async () => {
          expectStatus(await addToCart(c3, SAMPLE.bananas, 1), 201);
          return checkout(c3);
        },
      },
    ];
    for (const c of checks) {
      const res = await withFailingWrite(c.table, c.event, c.call);
      expectError(res, 500, 'INTERNAL_ERROR');
      expect(JSON.stringify(res.body), c.table).not.toMatch(/FQT forced failure|trigger|plpgsql|SQL|stack/i);
    }
  });


  // ------------------------------------------------------------ referential integrity
  it('G-27 rows with missing parents in cart_items, order_items, orders, addresses, product_images → each rejected by its foreign key', () => {
    const missing = lit(randomUUID());
    const inserts = [
      `INSERT INTO cart.cart_items (cart_id, product_id, product_name_snapshot, unit_price_snapshot, quantity) VALUES (${missing}, ${lit(SAMPLE.bananas)}, 'x', 1.00, 1);`,
      `INSERT INTO checkout.order_items (order_id, position, product_id, product_name, quantity, unit_price, line_total) VALUES (${missing}, 1, ${lit(SAMPLE.bananas)}, 'x', 1, 1.00, 1.00);`,
      `INSERT INTO checkout.orders (shipping_address_id, contact_email, subtotal, tax, shipping_fee, total, currency) VALUES (${missing}, 'x@example.com', 1.00, 0.00, 0.00, 1.00, 'USD');`,
      `INSERT INTO auth.addresses (user_id, line1, city, region, postal_code, country) VALUES (${missing}, '1 A St', 'Huntsville', 'AL', '35801', 'US');`,
      `INSERT INTO search.product_images (product_id, url) VALUES (${missing}, '/x.jpg');`,
    ];
    for (const sql of inserts) expect(rejected(sql), sql.slice(0, 40)).toMatch(/violates foreign key constraint/);
  });

  /** G-28 to G-31: an order whose transaction fails at one write rolls back fully. */
  async function failedPlacement(table: string, event: 'INSERT' | 'UPDATE' | 'DELETE'): Promise<void> {
    expectStatus(await addToCart(c3, SAMPLE.carrots, 1), 201);
    const before = { orders: orderCount(c3.id), stock: psqlValue(`SELECT inventory_count FROM search.products WHERE id = ${lit(SAMPLE.carrots)};`) };
    const started = clusterNow();
    const res = await withFailingWrite(table, event, () => checkout(c3));
    expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(500);
    expect(orderCount(c3.id)).toBe(before.orders);
    expect(psqlValue(`SELECT inventory_count FROM search.products WHERE id = ${lit(SAMPLE.carrots)};`)).toBe(before.stock);
    expect(psqlValue(`SELECT status FROM cart.carts WHERE user_id = ${lit(c3.id)} AND status = 'ACTIVE';`)).toBe('ACTIVE');
    const cart = await api('GET', '/cart', { as: c3 });
    expect(cart.body.items.map((i: { productId: string }) => i.productId)).toContain(SAMPLE.carrots);
    expect(gatewayCalls(started).map((c) => c.op).filter((op) => op !== 'describeToken')).toEqual(['authorize', 'void']);
  }

  it('G-28 failure at the inventory decrement → full rollback, authorization voided, cart ACTIVE', async () => {
    await failedPlacement('search.products', 'UPDATE');
  });
  it('G-29 failure at the order insert → full rollback, authorization voided, cart ACTIVE', async () => {
    await failedPlacement('checkout.orders', 'INSERT');
  });
  it('G-30 failure at the payment insert → full rollback, authorization voided, cart ACTIVE', async () => {
    await failedPlacement('checkout.payments', 'INSERT');
  });
  it('G-31 failure at the cart clear → full rollback, authorization voided, cart ACTIVE', async () => {
    await failedPlacement('cart.cart_items', 'DELETE');
  });

  it('G-32 a second cart_items row for the same cart and product → rejected by the (cart_id, product_id) unique constraint', () => {
    const [cartId, productId] = psql(`SELECT cart_id, product_id FROM cart.cart_items WHERE id = ${lit(c1Item)};`, { readOnly: true })[0]!;
    const message = rejected(
      `INSERT INTO cart.cart_items (cart_id, product_id, product_name_snapshot, unit_price_snapshot, quantity) VALUES (${lit(cartId!)}, ${lit(productId!)}, 'dup', 1.00, 1);`,
    );
    expect(message).toMatch(/duplicate key value violates unique constraint/);
  });

  it("G-33 order lines for P-PRICE vs its current catalog price → order prices unchanged by D-11's change", async () => {
    let orderId = state().values['P-PRICE order'];
    const productId = namedProduct('P-PRICE', { price: '4.00', inventory: 50 });
    if (!orderId) {
      setPrice(productId, '4.00');
      expectStatus(await addToCart(c2, productId, 1), 201);
      setPrice(productId, '5.25');
      const res = await checkout(c2);
      expectStatus(res, 201);
      orderId = res.body.orderId as string;
      update((s) => {
        s.values['P-PRICE order'] = orderId!;
      });
    }
    const [unitPrice, catalogPrice] = psql(
      `SELECT i.unit_price::text, p.price::text FROM checkout.order_items i JOIN search.products p ON p.id = i.product_id
        WHERE i.order_id = ${lit(orderId)} AND i.product_id = ${lit(productId)};`,
      { readOnly: true },
    )[0]!;
    expect(unitPrice).not.toBe(catalogPrice);
  });

  // ------------------------------------------------------------ schema ownership
  it("G-34 each service's migrations → its tables were created only by its own migrations, in its own schema", () => {
    const owners = { auth: 'auth', 'product-search': 'search', cart: 'cart', checkout: 'checkout' } as const;
    for (const [service, schema] of Object.entries(owners)) {
      const dir = join(REPO, 'services', service, 'migrations');
      const created = new Set<string>();
      for (const file of readdirSync(dir).filter((f) => f.endsWith('.up.sql'))) {
        for (const m of readFileSync(join(dir, file), 'utf8').matchAll(/CREATE TABLE (?:IF NOT EXISTS )?([\w.]+)/gi)) {
          const name = m[1]!;
          // Unqualified names land in the service's own schema (search_path).
          expect(!name.includes('.') || name.startsWith(`${schema}.`), `${service}: ${name}`).toBe(true);
          created.add(name.split('.').at(-1)!);
        }
      }
      const tables = psql(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = ${lit(schema)} AND table_name <> 'schema_migrations' ORDER BY 1;`,
        { readOnly: true },
      ).map(([t]) => t!);
      expect(tables, schema).toEqual([...created].sort());
    }
  });

  it('G-35 a fresh order and cancellation → Checkout writes other schemas only for cart status, cart_items, and inventory', async () => {
    const writes = await attributedWrites(async () => {
      expectStatus(await addToCart(c3, SAMPLE.bananas, 1), 201);
      const placed = await checkout(c3);
      expectStatus(placed, 201);
      expectStatus(await internal('checkout', 'POST', `/internal/orders/${placed.body.orderId}/status`, { body: { newStatus: 'CANCELLED' } }), 200);
      expectStatus(await api('PUT', '/auth/profile', { as: c2, body: { displayName: 'Customer C-02 G-35' } }), 200);
    });
    const allowed = [/^UPDATE cart\.carts SET status/i, /^DELETE FROM cart\.cart_items WHERE cart_id/i, /^UPDATE search\.products p/i];
    const crossSchema = writes.filter((w) => w.schema !== null && w.schema !== OWN_SCHEMA[w.service]);
    for (const w of crossSchema) {
      expect(w.service, w.sql).toBe('checkout');
      expect(allowed.some((a) => a.test(w.sql.trim())), w.sql).toBe(true);
    }
    // The run really saw the expected cross-schema writes, attributed to Checkout.
    expect(crossSchema.some((w) => /^UPDATE search\.products/i.test(w.sql.trim()))).toBe(true);
  });

  // ------------------------------------------------------------ address snapshots
  /** C-02's order placed from its saved address (E-26), placed now if missing. */
  async function savedAddressOrder(): Promise<{ orderId: string; addressId: string; line1: string }> {
    let addressId = state().values['C-02 default address'];
    let orderId = state().values['C-02 saved-address order'];
    if (!addressId) {
      const res = await api('POST', '/auth/addresses', {
        as: c2,
        body: { line1: '1 First St', line2: null, city: 'Huntsville', region: 'AL', postalCode: '35801', country: 'US', isDefault: true },
      });
      expectStatus(res, 201);
      addressId = res.body.id as string;
    }
    if (!orderId) {
      expectStatus(await addToCart(c2, SAMPLE.bananas, 1), 201);
      const res = await checkout(c2, { savedAddressId: addressId });
      expectStatus(res, 201);
      orderId = res.body.orderId as string;
      update((s) => {
        s.values['C-02 default address'] = addressId!;
        s.values['C-02 saved-address order'] = orderId!;
      });
    }
    const line1 = psqlValue(
      `SELECT a.line1 FROM checkout.orders o JOIN checkout.order_shipping_addresses a ON a.id = o.shipping_address_id WHERE o.id = ${lit(orderId)};`,
    )!;
    return { orderId, addressId, line1 };
  }

  it("G-36 C-02 edits the saved address its order used, reopens the order → the order's address is unchanged", async () => {
    const { orderId, addressId, line1 } = await savedAddressOrder();
    expectStatus(await api('PUT', `/auth/addresses/${addressId}`, { as: c2, body: { line1: '77 Changed Ave' } }), 200);
    const order = await api('GET', `/orders/${orderId}`, { as: c2 });
    expectStatus(order, 200);
    expect(order.body.shippingAddress.line1).toBe(line1);
  });

  it("G-37 C-02 deletes that saved address, reopens the order → the order's address is unchanged", async () => {
    const { orderId, addressId, line1 } = await savedAddressOrder();
    expectStatus(await api('DELETE', `/auth/addresses/${addressId}`, { as: c2 }), 204);
    const order = await api('GET', `/orders/${orderId}`, { as: c2 });
    expectStatus(order, 200);
    expect(order.body.shippingAddress.line1).toBe(line1);
  });

  it('G-38 checkout from a saved address → Checkout never writes auth.addresses; addresses.user_id is NOT NULL', async () => {
    expect(psqlValue("SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'addresses' AND column_name = 'user_id';")).toBe('NO');
    const writes = await attributedWrites(async () => {
      const saved = await api('POST', '/auth/addresses', {
        as: c2,
        body: { line1: '38 Snapshot Rd', line2: null, city: 'Huntsville', region: 'AL', postalCode: '35801', country: 'US' },
      });
      expectStatus(saved, 201);
      expectStatus(await addToCart(c2, SAMPLE.bananas, 1), 201);
      expectStatus(await checkout(c2, { savedAddressId: saved.body.id }), 201);
      expectStatus(await api('PUT', `/auth/addresses/${saved.body.id}`, { as: c2, body: { line1: '38 Changed Rd' } }), 200);
    });
    const addressWrites = writes.filter((w) => /(INSERT INTO|UPDATE|DELETE FROM)\s+(auth\.)?addresses\b/i.test(w.sql));
    expect(addressWrites.length, "Auth's own address writes were seen").toBeGreaterThan(0);
    expect(addressWrites.filter((w) => w.service !== 'auth').map((w) => `${w.service}: ${w.sql}`)).toEqual([]);
  });

  // ------------------------------------------------------------ gateway calls vs transactions
  // Measured on fresh orders: the gateway timing log line (written when the
  // call returns, with its duration) against the transaction's start
  // (now(), stored in created_at / changed_at) or the logged ROLLBACK.

  it('G-39 an authorization vs its order transaction → the authorization finished before BEGIN', async () => {
    expectStatus(await addToCart(c3, SAMPLE.bananas, 1), 201);
    const started = clusterNow();
    const res = await checkout(c3);
    expectStatus(res, 201);
    const auth = gatewayCalls(started).find((c) => c.op === 'authorize');
    expect(auth, 'authorize logged').toBeDefined();
    const begin = epochMs(`SELECT extract(epoch FROM created_at) FROM checkout.orders WHERE id = ${lit(res.body.orderId)};`);
    // Log lines are timestamped a few ms after they're written; allow for that.
    expect(auth!.at - auth!.ms - LOG_SLACK_MS).toBeLessThan(begin);
    expect(auth!.at).toBeLessThanOrEqual(begin + LOG_SLACK_MS);
  });

  it('G-40 a void after a failed placement vs the ROLLBACK → the void started after ROLLBACK', async () => {
    statementLogging(true);
    expectStatus(await addToCart(c3, SAMPLE.bananas, 1), 201);
    const started = clusterNow();
    const res = await withFailingWrite('checkout.orders', 'INSERT', () => checkout(c3));
    expect(res.status).toBeGreaterThanOrEqual(500);
    const voided = gatewayCalls(started).find((c) => c.op === 'void');
    expect(voided, 'void logged').toBeDefined();
    const rollbacks = databaseLogs(started)
      .split('\n')
      .map((l) => /^(\S+) .*LOG:\s+statement: ROLLBACK/.exec(l))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => Date.parse(m[1]!))
      .filter((t) => t <= voided!.at);
    expect(rollbacks.length, 'ROLLBACK in the statement log').toBeGreaterThan(0);
    expect(Math.max(...rollbacks)).toBeLessThanOrEqual(voided!.at - voided!.ms + LOG_SLACK_MS);
  });

  it('G-41 a cancellation void vs the cancellation transaction → the void finished before BEGIN', async () => {
    expectStatus(await addToCart(c3, SAMPLE.bananas, 1), 201);
    const placed = await checkout(c3);
    expectStatus(placed, 201);
    const started = clusterNow();
    expectStatus(await internal('checkout', 'POST', `/internal/orders/${placed.body.orderId}/status`, { body: { newStatus: 'CANCELLED' } }), 200);
    const voided = gatewayCalls(started).find((c) => c.op === 'void');
    expect(voided, 'void logged').toBeDefined();
    const begin = epochMs(
      `SELECT extract(epoch FROM changed_at) FROM checkout.order_status_history WHERE order_id = ${lit(placed.body.orderId)} AND to_status = 'CANCELLED';`,
    );
    expect(voided!.at - voided!.ms - LOG_SLACK_MS).toBeLessThan(begin);
    expect(voided!.at).toBeLessThanOrEqual(begin + LOG_SLACK_MS);
  });

  // ------------------------------------------------------------ rate limit (last: it throttles this source)
  it('G-24 public requests faster than the default rate (100/min) → 429 RATE_LIMITED with Retry-After', async () => {
    restoreDefaults();
    const res = await Promise.all(Array.from({ length: 130 }, () => api('GET', '/products/featured')));
    const limited = res.filter((r) => r.status === 429);
    expect(limited.length).toBeGreaterThan(0);
    expectError(limited[0]!, 429, 'RATE_LIMITED');
    const retryAfter = Number(limited[0]!.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThan(0);
    // Let the window reset so the next portion isn't throttled.
    await sleep(retryAfter + 1);
    // The Gateway restart above plus the ~61 s wait can pass the default 120 s
    // on a slow computer.
  }, 240_000);
});
