import { execFileSync, spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ERROR_STATUS } from '../../packages/shared/src/errors.ts';
import { CATEGORIES, createProduct, inventory, lit, SAMPLE } from '../lib/catalog.ts';
import { ADDRESS, addToCart, choosePayment, confirm, prepareCheckout, submitAddress, summary, TOKENS } from '../lib/checkout.ts';
import { FQT_DIR, GATEWAY_URL, KUBE_CONTEXT, NAMESPACE, SERVICES, resultsDir } from '../lib/config.ts';
import { customer, emailFor, PASSWORD, register, remember, runTag, verify } from '../lib/customers.ts';
import type { Customer } from '../lib/customers.ts';
import { note } from '../lib/evidence.ts';
import { api, direct, expectError, expectStatus } from '../lib/http.ts';
import type { ApiResponse } from '../lib/http.ts';
import { psql, psqlValue, scale, secret, waitForGateway } from '../lib/kube.ts';
import { latestAuthEmail, waitForOrderEmails } from '../lib/mail.ts';
import { applyRunSettings } from '../lib/settings.ts';

// Portion H: Performance and Reliability (FQT plan §12). Nominal load and
// response-time targets, behavior when a dependency is down, the payment
// circuit breaker, contract checks, and availability evidence. Run after a
// database reset (FQT plan §3.5): bash k8s/reset-db.sh.
//
// Nominal load is FQT_LOAD_USERS virtual users (default 10), each sending its
// next request as soon as the last one answers, for FQT_LOAD_SECONDS
// (default 20) per step. Times are measured by the driver on the test
// machine, so they include the local network hop to the kind node.

const USERS = Number(process.env.FQT_LOAD_USERS ?? 10);
const SECONDS = Number(process.env.FQT_LOAD_SECONDS ?? 20);
const REPO = join(FQT_DIR, '..');

const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));

interface LoadResult {
  count: number;
  errors: string[];
  timings: number[];
  p95: number;
  max: number;
}

/** Resolves once something accepts TCP connections on localhost:`port` (up to ~10 s). */
async function waitForPort(port: number): Promise<void> {
  for (let i = 0; i < 50; i++) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.end();
        resolve(true);
      });
      socket.on('error', () => resolve(false));
    });
    if (open) return;
    await sleep(0.2);
  }
  throw new Error(`nothing is listening on localhost:${port}`);
}

function percentile(xs: number[], p: number): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

/**
 * Closed-loop load: `users` virtual users each run `op` back to back for
 * `seconds`. `op` returns the time to record for one operation (ms), or
 * throws to count an error. Records the parameters and results as evidence.
 */
async function runLoad(name: string, op: (user: number, i: number) => Promise<number>, users = USERS, seconds = SECONDS): Promise<LoadResult> {
  const until = Date.now() + seconds * 1000;
  const timings: number[] = [];
  const errors: string[] = [];
  await Promise.all(
    Array.from({ length: users }, async (_, user) => {
      for (let i = 0; Date.now() < until; i++) {
        try {
          timings.push(await op(user, i));
        } catch (err) {
          errors.push((err as Error).message);
        }
      }
    }),
  );
  const result = { count: timings.length, errors, timings, p95: percentile(timings, 95), max: Math.max(0, ...timings) };
  note(
    `${name}: ${users} users for ${seconds} s; ${result.count} operations, ${errors.length} errors, ` +
      `p95 ${result.p95} ms, max ${result.max} ms`,
  );
  return result;
}

/** Fails the operation unless the response has this status. */
function ok(res: ApiResponse, status: number, what: string): void {
  if (res.status !== status) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
}

/** The gateway time Checkout reports in Server-Timing (services/checkout/src/gateway-timing.ts). */
function gatewayMs(res: ApiResponse): number {
  const m = /gateway;dur=([\d.]+)/.exec(res.headers.get('server-timing') ?? '');
  return m ? Number(m[1]) : 0;
}

/** Asserts the body has every documented required field. */
function hasFields(body: unknown, fields: string[], what: string): void {
  expect(body, what).toBeTypeOf('object');
  for (const f of fields) expect(body as Record<string, unknown>, `${what}.${f}`).toHaveProperty(f);
}

function orderCount(userId: string): number {
  return Number(psqlValue(`SELECT count(*) FROM checkout.orders WHERE user_id = ${lit(userId)};`));
}

function cartLineCount(userId: string): number {
  return Number(
    psqlValue(
      `SELECT count(*) FROM cart.cart_items ci JOIN cart.carts c ON c.id = ci.cart_id
        WHERE c.user_id = ${lit(userId)} AND c.status = 'ACTIVE';`,
    ),
  );
}

// ---------------------------------------------------------------- availability probe (H-21)
const availability = { checks: 0, up: 0, startedAt: '' };
let probe: NodeJS.Timeout | undefined;

function startProbe(): void {
  availability.startedAt = new Date().toISOString();
  probe = setInterval(async () => {
    availability.checks += 1;
    try {
      const [browse, health] = await Promise.all([
        fetch(`${GATEWAY_URL}/api/products/featured`, { signal: AbortSignal.timeout(3_000) }),
        fetch(`${GATEWAY_URL}/health/services`, { signal: AbortSignal.timeout(3_000) }),
      ]);
      if (browse.ok && health.ok) availability.up += 1;
    } catch {
      // Counted as down.
    }
  }, 5_000);
}

describe('Portion H: Performance and Reliability', () => {
  const loadUsers: Customer[] = [];
  let loadProduct = '';

  beforeAll(async () => {
    applyRunSettings();
    for (let i = 1; i <= USERS; i++) loadUsers.push(await customer(`L-${String(i).padStart(2, '0')}`));
    loadProduct = createProduct({ name: 'FQT load product', price: '2.50', inventory: 1_000_000, categoryId: CATEGORIES.fruits });
    startProbe();
  });

  afterAll(() => {
    if (probe) clearInterval(probe);
  });

  // ------------------------------------------------------------ response times
  it('H-1  nominal search and browsing load → 95% within 500 ms', async () => {
    const browse = [
      '/products?query=banana',
      '/products?query=milk',
      '/products/featured',
      '/categories',
      `/products/${SAMPLE.cheddar}`,
      `/products?categoryId=${CATEGORIES.produce}&sort=price_asc`,
      `/categories/${CATEGORIES.dairy}`,
    ];
    const result = await runLoad('H-1 search and browsing', async (user, i) => {
      const res = await api('GET', browse[(user + i) % browse.length]!);
      ok(res, 200, 'browse');
      return res.ms;
    });
    expect(result.errors, result.errors[0]).toEqual([]);
    expect(result.count).toBeGreaterThan(0);
    expect(result.p95, `p95 of ${result.count} requests`).toBeLessThanOrEqual(500);
  });

  it('H-2  nominal cart add, adjust, and remove load → updated pricing within 1 s', async () => {
    const result = await runLoad('H-2 cart add/adjust/remove', async (user) => {
      const as = loadUsers[user]!;
      const add = await api('POST', '/cart/items', { as, body: { productId: loadProduct, quantity: 1 } });
      ok(add, 201, 'add');
      const item = (add.body.items as { id: string; productId: string }[]).find((x) => x.productId === loadProduct)!;
      const adjust = await api('PATCH', `/cart/items/${item.id}`, { as, body: { quantity: 2 } });
      ok(adjust, 200, 'adjust');
      if (typeof adjust.body.subtotal !== 'string') throw new Error('adjust: no subtotal in the response');
      const remove = await api('DELETE', `/cart/items/${item.id}`, { as });
      ok(remove, 200, 'remove');
      return Math.max(add.ms, adjust.ms, remove.ms);
    });
    expect(result.errors, result.errors[0]).toEqual([]);
    expect(result.p95, `p95 of ${result.count} add/adjust/remove rounds (slowest call each)`).toBeLessThanOrEqual(1_000);
  });

  const approvedOrders: string[] = [];

  it('H-3  nominal checkout load → 95% of submissions within 2 s, excluding gateway time', async () => {
    const result = await runLoad('H-3 checkout (confirm time minus Server-Timing gateway time)', async (user) => {
      const as = loadUsers[user]!;
      ok(await addToCart(as, loadProduct, 1), 201, 'add');
      const version = await prepareCheckout(as, { token: TOKENS.approve });
      const res = await confirm(as, version);
      ok(res, 201, 'confirm');
      approvedOrders.push(res.body.orderId);
      return Math.max(0, res.ms - gatewayMs(res));
    });
    expect(result.errors, result.errors[0]).toEqual([]);
    expect(result.p95, `p95 of ${result.count} checkouts`).toBeLessThanOrEqual(2_000);
  });

  it('H-4  checkout load with one checkout held 8 s at the gateway → the others still within 2 s', async () => {
    const product = createProduct({ name: 'FQT H-4 shared product', price: '3.00', inventory: 100_000 });
    const slow = loadUsers[0]!;
    ok(await addToCart(slow, product, 1), 201, 'add');
    const slowVersion = await prepareCheckout(slow, { token: TOKENS.delay8s });
    const slowConfirm = confirm(slow, slowVersion);
    await sleep(1); // the slow authorization is now in progress
    const others = await runLoad(
      'H-4 checkouts with the same product while one is held 8 s',
      async (user) => {
        const as = loadUsers[user + 1]!;
        ok(await addToCart(as, product, 1), 201, 'add');
        const res = await confirm(as, await prepareCheckout(as, { token: TOKENS.approve }));
        ok(res, 201, 'confirm');
        return Math.max(0, res.ms - gatewayMs(res));
      },
      Math.max(1, USERS - 1),
      6,
    );
    const held = await slowConfirm;
    expectStatus(held, 201);
    note(`H-4 held checkout: ${held.ms} ms total, ${gatewayMs(held)} ms at the gateway`);
    expect(gatewayMs(held)).toBeGreaterThanOrEqual(7_900);
    expect(others.errors, others.errors[0]).toEqual([]);
    expect(others.max, `slowest of ${others.count} other checkouts`).toBeLessThanOrEqual(2_000);
  });

  it('H-5  approved checkouts under load → every order has a consistent order and payment record', () => {
    expect(approvedOrders.length).toBeGreaterThan(0);
    const ids = approvedOrders.map(lit).join(', ');
    const found = Number(psqlValue(`SELECT count(*) FROM checkout.orders WHERE id IN (${ids});`));
    const bad = psql(
      `SELECT o.id FROM checkout.orders o
         LEFT JOIN checkout.payments p ON p.order_id = o.id
        WHERE o.id IN (${ids})
          AND (p.id IS NULL OR p.status <> 'AUTHORIZED' OR p.amount <> o.total OR o.status <> 'PLACED'
               OR NOT EXISTS (SELECT 1 FROM checkout.order_items i WHERE i.order_id = o.id)
               OR (SELECT count(*) FROM checkout.payments p2 WHERE p2.order_id = o.id) <> 1);`,
      { readOnly: true },
    );
    expect(found).toBe(approvedOrders.length);
    expect(bad.map((r) => r[0]), 'orders with a missing or mismatched payment').toEqual([]);
  });

  it('H-6  declined and timed-out checkouts under load → no order, payment, or inventory change', async () => {
    // Two timeouts at most: each counts toward the circuit breaker (5 in 60 s).
    const product = createProduct({ name: 'FQT H-6 product', price: '4.00', inventory: 1_000 });
    const before = inventory(product);
    const failing: Customer[] = [];
    for (let i = 1; i <= 4; i++) failing.push(await customer(`H6-${i}`));
    const ordersBefore = failing.map((c) => orderCount(c.id));
    const tokens = [TOKENS.declineFunds, TOKENS.declineExpired, TOKENS.timeout, TOKENS.timeout];
    const expected = [402, 402, 504, 504];
    const results = await Promise.all(
      failing.map(async (as, i) => {
        ok(await addToCart(as, product, 1), 201, 'add');
        return confirm(as, await prepareCheckout(as, { token: tokens[i] }));
      }),
    );
    results.forEach((res, i) => expect(res.status, `${tokens[i]}: ${JSON.stringify(res.body)}`).toBe(expected[i]));
    expect(inventory(product)).toBe(before);
    expect(failing.map((c) => orderCount(c.id))).toEqual(ordersBefore);
  });

  // ------------------------------------------------------------ email
  it('H-7  Checkout notifier unit tests → a failed delivery never fails the request and is retried', () => {
    // A clean environment: the child Vitest must not think it's a worker of this run.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VITEST') && k !== 'NODE_OPTIONS'));
    const out = execFileSync(
      process.execPath,
      [join(REPO, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'services/checkout/test/units.test.ts', '-t', 'notifier'],
      { cwd: REPO, env, encoding: 'utf8', stdio: 'pipe' },
    );
    note(`H-7 notifier unit tests: ${out.split('\n').find((l) => l.includes('Tests')) ?? 'passed'}`);
  });

  it('H-8  register and place an order → each email logged with the right template and recipient', async () => {
    const e = emailFor('H-8');
    const user = await register(e, PASSWORD, 'Customer H-8');
    const verification = await latestAuthEmail(e, 'EMAIL_VERIFICATION');
    expect(verification?.to).toBe(e);
    await verify(e);
    remember('H-8', { email: e, password: PASSWORD, displayName: 'Customer H-8', id: user.id });
    const c = await customer('H-8');
    ok(await addToCart(c, loadProduct, 1), 201, 'add');
    const res = await confirm(c, await prepareCheckout(c));
    expectStatus(res, 201);
    const emails = await waitForOrderEmails({ orderId: res.body.orderId, template: 'ORDER_CONFIRMATION' });
    expect(emails.map((m) => m.to)).toEqual([e]);
  });

  // ------------------------------------------------------------ dependencies down
  // Prepared while everything is up: tokens, a saved address, a cart line.
  let dep: Customer;
  let savedAddressId = '';

  it('H-9  auth scaled to 0 → login and saved-address checkout 502 DEPENDENCY_UNAVAILABLE, nothing changed', async () => {
    dep = await customer('H-9');
    const addr = await api('POST', '/auth/addresses', { as: dep, body: { ...ADDRESS, isDefault: true } });
    expectStatus(addr, 201);
    savedAddressId = addr.body.id;
    ok(await addToCart(dep, loadProduct, 1), 201, 'add');
    const orders = orderCount(dep.id);

    scale('auth', 0);
    try {
      expectError(await api('POST', '/auth/login', { body: { email: dep.email, password: PASSWORD } }), 502, 'DEPENDENCY_UNAVAILABLE');
      expectError(await submitAddress(dep, { savedAddressId }), 502, 'DEPENDENCY_UNAVAILABLE');
    } finally {
      scale('auth', 1);
    }
    expect(orderCount(dep.id)).toBe(orders);
  });

  it('H-10 auth back, cart scaled to 0 → opening checkout 502 DEPENDENCY_UNAVAILABLE, nothing changed', async () => {
    const lines = cartLineCount(dep.id);
    scale('cart', 0);
    try {
      expectError(await submitAddress(dep), 502, 'DEPENDENCY_UNAVAILABLE');
      expectError(await api('GET', '/cart', { as: dep }), 502, 'DEPENDENCY_UNAVAILABLE');
    } finally {
      scale('cart', 1);
    }
    expect(cartLineCount(dep.id)).toBe(lines);
  });

  it('H-11 cart back, product-search scaled to 0 → add to cart 502 DEPENDENCY_UNAVAILABLE, cart unchanged', async () => {
    const lines = cartLineCount(dep.id);
    scale('product-search', 0);
    try {
      expectError(await addToCart(dep, SAMPLE.apples, 1), 502, 'DEPENDENCY_UNAVAILABLE');
      expect(cartLineCount(dep.id)).toBe(lines);
    } finally {
      scale('product-search', 1);
    }
  });

  it('H-12 product-search back → login, saved-address checkout, and add to cart all succeed', async () => {
    expectStatus(await api('POST', '/auth/login', { body: { email: dep.email, password: PASSWORD } }), 200);
    dep = await customer('H-9');
    expectStatus(await submitAddress(dep, { savedAddressId }), 200);
    expectStatus(await addToCart(dep, SAMPLE.apples, 1), 201);
  });

  // ------------------------------------------------------------ database down
  let dbCustomer: Customer;
  let dbLines = 0;

  it('H-13 postgres scaled to 0 → every domain service reports not ready', async () => {
    dbCustomer = await customer('H-13');
    dbLines = cartLineCount(dbCustomer.id);
    scale('statefulset/postgres', 0);
    for (const service of SERVICES) {
      const ready = await direct(service, 'GET', '/ready');
      expect(ready.status, `${service} /ready`).not.toBe(200);
      note(`H-13 ${service} /ready → ${ready.status}`);
    }
  });

  it('H-14 requests while the database is down → refused (no 2xx), no partial writes', async () => {
    try {
      const search = await api('GET', '/products?query=banana');
      const add = await addToCart(dbCustomer, loadProduct, 1);
      // Kubernetes takes unready pods out of their Service, so the Gateway may
      // answer 502 where the service itself would answer 503 (FQT plan §15.1).
      note(`H-14 observed: search ${search.status} ${search.body?.error?.code}, add to cart ${add.status} ${add.body?.error?.code}`);
      for (const res of [search, add]) {
        expect(res.status).toBeGreaterThanOrEqual(500);
        expect(res.body.error.code).toMatch(/^(SERVICE_UNAVAILABLE|DEPENDENCY_UNAVAILABLE)$/);
      }
    } finally {
      scale('statefulset/postgres', 1);
      for (const service of SERVICES) waitForGateway(service);
    }
    expect(cartLineCount(dbCustomer.id)).toBe(dbLines);
  });

  it('H-15 postgres back → /ready reports ready, requests succeed again', async () => {
    for (const service of SERVICES) expectStatus(await direct(service, 'GET', '/ready'), 200);
    expectStatus(await api('GET', '/products?query=banana'), 200);
    expectStatus(await addToCart(dbCustomer, loadProduct, 1), 201);
  });

  // ------------------------------------------------------------ circuit breaker
  let breaker: Customer;

  it('H-16 5 payment-step calls with "unavailable" tokens within 60 s → circuit breaker opens', async () => {
    breaker = await customer('H-16');
    ok(await addToCart(breaker, loadProduct, 1), 201, 'add');
    expectStatus(await submitAddress(breaker), 200);
    for (let i = 0; i < 5; i++) {
      expectError(await choosePayment(breaker, { token: TOKENS.unavailable }), 502, 'PAYMENT_GATEWAY_UNAVAILABLE');
    }
  });

  it('H-17 checkouts while the breaker is open → fail fast with 502', async () => {
    const res = await choosePayment(breaker, { token: TOKENS.approve });
    expectError(res, 502, 'PAYMENT_GATEWAY_UNAVAILABLE');
    expect(res.ms, 'fails fast, without waiting on the gateway').toBeLessThan(1_000);
  });

  it('H-18 after 30 s, a checkout with an approving token → succeeds; the breaker closes', async () => {
    await sleep(31);
    expectStatus(await choosePayment(breaker, { token: TOKENS.approve }), 200);
    const s = await summary(breaker);
    expectStatus(s, 200);
    expectStatus(await confirm(breaker, s.body.summaryVersion), 201);
    // Closed: the next checkout goes through normally too.
    ok(await addToCart(breaker, loadProduct, 1), 201, 'add');
    expectStatus(await confirm(breaker, await prepareCheckout(breaker)), 201);
  }, 120_000);

  // ------------------------------------------------------------ contracts
  it('H-19 representative call on each ICD interface → documented status and required fields', async () => {
    hasFields((await api('GET', '/products?query=banana')).body, ['items', 'page', 'pageSize', 'totalItems', 'totalPages'], 'search');
    const item = (await api('GET', '/products?query=banana')).body.items[0];
    hasFields(item, ['id', 'sku', 'name', 'price', 'brand', 'primaryImageUrl', 'availability'], 'search item');
    hasFields((await api('GET', '/products/featured')).body, ['items'], 'featured');
    const detail = await api('GET', `/products/${SAMPLE.cheddar}`);
    expectStatus(detail, 200);
    hasFields(detail.body, ['id', 'sku', 'name', 'description', 'price', 'brand', 'category', 'images', 'inventoryCount', 'availability'], 'product');
    const categories = await api('GET', '/categories');
    hasFields(categories.body.categories[0], ['id', 'name', 'parentCategoryId', 'hasSubcategories'], 'category');
    hasFields((await api('GET', `/categories/${CATEGORIES.dairy}`)).body, ['id', 'name', 'parentCategoryId', 'subcategories'], 'category detail');

    const c = await customer('H-19');
    const loginRes = await api('POST', '/auth/login', { body: { email: c.email, password: c.password } });
    hasFields(loginRes.body, ['accessToken', 'refreshToken', 'tokenType', 'expiresIn', 'user'], 'login');
    hasFields((await api('GET', '/auth/profile', { as: c })).body, ['id', 'email', 'displayName', 'emailVerified', 'contactPhone', 'createdAt'], 'profile');

    const add = await addToCart(c, loadProduct, 1);
    expectStatus(add, 201);
    hasFields(add.body, ['cartId', 'status', 'items', 'subtotal', 'itemCount'], 'cart');
    hasFields(add.body.items[0], ['id', 'productId', 'name', 'quantity', 'unitPriceSnapshot', 'lineTotal'], 'cart item');

    hasFields((await api('GET', '/checkout/payment-methods', { as: c })).body, ['paymentMethods'], 'payment methods');
    const address = await submitAddress(c);
    expectStatus(address, 200);
    hasFields(address.body, ['checkoutId', 'step', 'nextStep', 'shippingAddress', 'contactEmail', 'expiresAt'], 'address step');
    const payment = await choosePayment(c);
    expectStatus(payment, 200);
    hasFields(payment.body, ['checkoutId', 'step', 'nextStep', 'paymentMethod', 'expiresAt'], 'payment step');
    const s = await summary(c);
    hasFields(s.body, ['checkoutId', 'step', 'summaryVersion', 'items', 'shippingAddress', 'paymentMethod', 'expiresAt'], 'summary');
    hasFields(s.body, ['subtotal', 'tax', 'shippingFee', 'total', 'currency'], 'summary totals');
    const placed = await confirm(c, s.body.summaryVersion);
    expectStatus(placed, 201);
    hasFields(placed.body, ['orderId', 'status', 'createdAt', 'items', 'shippingAddress', 'payment', 'confirmationEmailQueued', 'accountCreationOffer'], 'confirmation');
    hasFields((await api('GET', '/orders', { as: c })).body, ['orders', 'page', 'pageSize', 'totalItems', 'totalPages'], 'order list');
    hasFields((await api('GET', `/orders/${placed.body.orderId}`, { as: c })).body, ['orderId', 'status', 'createdAt', 'items', 'shippingAddress', 'payment'], 'order');
  });

  it('H-20 every error code returned during this run → maps to exactly one HTTP status', () => {
    const statuses = new Map<string, Set<number>>();
    const lines = readFileSync(join(resultsDir(), 'evidence.jsonl'), 'utf8').split('\n').filter(Boolean);
    for (const line of lines) {
      const entry = JSON.parse(line) as { kind: string; response?: { status: number; body?: { error?: { code?: string } } } };
      const code = entry.kind === 'http' ? entry.response?.body?.error?.code : undefined;
      if (!code) continue;
      if (!statuses.has(code)) statuses.set(code, new Set());
      statuses.get(code)!.add(entry.response!.status);
    }
    const table = [...statuses].map(([code, s]) => `${code}=${[...s].join('/')}`).join(', ');
    note(`H-20 error codes seen: ${table}`);
    expect(statuses.size).toBeGreaterThan(0);
    for (const [code, s] of statuses) {
      expect([...s], code).toEqual([ERROR_STATUS[code as keyof typeof ERROR_STATUS]]);
    }
  });

  // ------------------------------------------------------------ evidence only
  it('H-21 availability during this portion → recorded as evidence (target 99.5% monthly)', () => {
    if (probe) clearInterval(probe);
    const pct = availability.checks ? ((100 * availability.up) / availability.checks).toFixed(1) : 'n/a';
    note(
      `H-21 availability since ${availability.startedAt}: ${availability.up}/${availability.checks} checks up (${pct}%), ` +
        'including the deliberate outages in H-9 to H-15',
    );
    expect(availability.checks).toBeGreaterThan(0);
  });

  // ------------------------------------------------------------ migrations
  // STP TC-MAINT-002: each service's versioned migrations apply and roll back
  // cleanly. Run with the project's own tool (npm run db:migrate, i.e.
  // .devcontainer/scripts/db-migrate.mjs) against a throwaway database in the
  // cluster's Postgres, reached through a port-forward; the deployment's own
  // database is never touched.
  it("H-23 every service's migrations on a throwaway database → apply, roll back fully, apply again cleanly", async () => {
    const SCHEMAS: Record<string, string> = { auth: 'auth', 'product-search': 'search', cart: 'cart', checkout: 'checkout' };
    const PORT = 15432;
    const db = `fqt_migrations_${runTag()}`.replace(/[^a-z0-9_]/g, '').slice(0, 60);
    /** "001_create_auth_tables", ... from the service's migration files, oldest first. */
    const versions = (service: string) =>
      readdirSync(join(REPO, 'services', service, 'migrations'))
        .filter((f) => f.endsWith('.up.sql'))
        .map((f) => f.slice(0, -'.up.sql'.length))
        .sort();
    /** The schema's tables, apart from the runner's own bookkeeping table. */
    const tables = (schema: string) =>
      Number(
        psql(
          `SELECT count(*) FROM information_schema.tables WHERE table_schema = '${schema}' AND table_name <> 'schema_migrations';`,
          { database: db, readOnly: true },
        )[0]![0],
      );

    psql(`DROP DATABASE IF EXISTS ${db} WITH (FORCE);`);
    psql(`CREATE DATABASE ${db};`);
    const forward = spawn('kubectl', ['--context', KUBE_CONTEXT, '--namespace', NAMESPACE, 'port-forward', 'pod/postgres-0', `${PORT}:5432`], {
      stdio: 'ignore',
      env: { ...process.env, MSYS_NO_PATHCONV: '1' },
    });
    try {
      // Database-level setup (extensions), as k8s/up.sh does for the real database.
      psql(readFileSync(join(REPO, '.devcontainer', 'initdb.sql'), 'utf8'), { database: db });
      await waitForPort(PORT);
      const env = {
        ...process.env,
        PGHOST: '127.0.0.1',
        PGPORT: String(PORT),
        PGUSER: psqlValue('SELECT current_user;')!,
        PGPASSWORD: secret('database-credentials', 'PGPASSWORD'),
        PGDATABASE: db,
      };
      const migrate = (...args: string[]) => {
        const out = execFileSync(process.execPath, [join(REPO, '.devcontainer', 'scripts', 'db-migrate.mjs'), ...args], {
          cwd: REPO,
          env,
          encoding: 'utf8',
        });
        note(`npm run db:migrate -- ${args.join(' ')}\n${out.trim()}`);
        return out;
      };

      // 1. Apply everything to the empty database.
      const first = migrate('up');
      const created: Record<string, number> = {};
      for (const [service, schema] of Object.entries(SCHEMAS)) {
        expect(first, service).toContain(`${service} (${schema}): applied ${versions(service).join(', ')}`);
        created[schema] = tables(schema);
        expect(created[schema], `${schema} tables`).toBeGreaterThan(0);
      }

      // 2. Roll each service all the way back: every table it created is gone.
      for (const [service, schema] of Object.entries(SCHEMAS)) {
        const all = versions(service);
        const out = migrate('down', service, '--steps', String(all.length));
        expect(out, service).toContain(`${service} (${schema}): rolled back ${[...all].reverse().join(', ')}`);
        expect(tables(schema), `${schema} tables after rolling back`).toBe(0);
      }

      // 3. Apply again: the same tables come back.
      const again = migrate('up');
      for (const [service, schema] of Object.entries(SCHEMAS)) {
        expect(again, service).toContain(`${service} (${schema}): applied ${versions(service).join(', ')}`);
        expect(tables(schema), `${schema} tables after re-applying`).toBe(created[schema]);
      }
    } finally {
      forward.kill();
      psql(`DROP DATABASE IF EXISTS ${db} WITH (FORCE);`);
    }
  }, 180_000);
});

