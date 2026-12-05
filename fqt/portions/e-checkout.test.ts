import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import { createProduct, inventory, lit, namedProduct, SAMPLE, setInventory } from '../lib/catalog.ts';
import {
  addToCart,
  ADDRESS,
  checkout,
  choosePayment,
  confirm,
  newGuest,
  orderRecord,
  prepareCheckout,
  submitAddress,
  summary,
  TOKENS,
  withFailingWrite,
} from '../lib/checkout.ts';
import { FQT_DIR } from '../lib/config.ts';
import { customer, freshEmailFor, PASSWORD, register, remember, verify } from '../lib/customers.ts';
import type { Customer } from '../lib/customers.ts';
import { note } from '../lib/evidence.ts';
import { api, expectError, expectStatus } from '../lib/http.ts';
import type { ApiResponse, Caller } from '../lib/http.ts';
import { currentEnv, databaseLogs, logs, psql, psqlValue, setEnv } from '../lib/kube.ts';
import { orderEmails, waitForOrderEmails } from '../lib/mail.ts';
import { statementLogging } from '../lib/settings.ts';
import { state, update } from '../lib/state.ts';

// Portion E: Customers Check Out (FQT plan Appendix A). Registered customers
// and guests complete the multi-step checkout; declines, timeouts, stock
// shortages, retries, and concurrent purchases leave the system consistent. For
// GUI steps the driver checks the server half; the tester checks the screen.
// Payment outcomes come from the stub's tokens (lib/checkout.ts), and its
// activity is read from Checkout's log.

const sleep = (s: number) => new Promise((r) => setTimeout(r, s * 1000));

/** kubectl's RFC 3339 timestamp (nanoseconds) as epoch ms. */
const epoch = (at: string) => Date.parse(at.replace(/(\.\d{3})\d+/, '$1'));

/** Checkout's log lines containing `text`. */
function checkoutLines(text: string): { at: string; line: string }[] {
  return logs('checkout')
    .split('\n')
    .filter((l) => l.includes(text))
    .map((l) => ({ at: l.split(' ')[0]!, line: l }));
}

/** How many times Checkout has logged `text` (compare before and after a step). */
const count = (text: string) => checkoutLines(text).length;

const AUTHORIZE = 'payment gateway authorize took';
const VOID = 'payment gateway void took';
const VOID_FAILED = 'could not void the authorization for checkout attempt';

/** The caller's cart (CART-EXT-01). */
async function cartOf(caller: Caller): Promise<{ cartId: string; status: string; items: { id: string; productId: string; quantity: number }[] }> {
  const res = await api('GET', '/cart', { as: caller });
  expectStatus(res, 200);
  return res.body;
}

/** Removes every line from the caller's cart. */
async function clearCart(caller: Caller): Promise<void> {
  for (const item of (await cartOf(caller)).items) {
    expectStatus(await api('DELETE', `/cart/items/${item.id}`, { as: caller }), 200);
  }
}

/** Makes sure the caller's cart has something in it. */
async function ensureItems(caller: Caller, productId: string = SAMPLE.bananas): Promise<void> {
  if ((await cartOf(caller)).items.length === 0) expectStatus(await addToCart(caller, productId, 1), 201);
}

const ordersOf = (userId: string) => Number(psqlValue(`SELECT count(*) FROM checkout.orders WHERE user_id = ${lit(userId)};`));
const toCents = (s: string) => Math.round(Number(s) * 100);

describe('Portion E: Customers Check Out', () => {
  let c01: Customer;
  let c01Order: ApiResponse;
  let c01Key = '';
  let c01Version = '';
  let c01CartId = '';
  let c01Lines: { productId: string; quantity: number }[] = [];
  let inventoryBefore: Record<string, number> = {};
  let guest: Caller;
  let guestOrder: ApiResponse;
  // New each time portion E runs: G-01 registers with it in E-32.
  const guestEmail = freshEmailFor('G-01');
  let pE36 = '';

  beforeAll(async () => {
    // So G can line up gateway calls with transactions (fqt/README.md,
    // "Settings the run changes").
    statementLogging(true);
    c01 = await customer('C-01');
  });

  // ------------------------------------------------------------ address step
  it('E-1  C-03, cart empty, starts checkout → 409 CART_EMPTY', async () => {
    const c03 = await customer('C-03');
    await clearCart(c03);
    expectError(await submitAddress(c03), 409, 'CART_EMPTY');
  });

  it('E-2  C-01 submits the address with each required field blank → 400 VALIDATION_ERROR for each', async () => {
    await ensureItems(c01);
    for (const field of ['line1', 'city', 'region', 'postalCode', 'country']) {
      const res = await submitAddress(c01, { address: { ...ADDRESS, [field]: '' } });
      expectError(res, 400, 'VALIDATION_ERROR');
      expect(res.body.error.details.field, field).toBe(`address.${field}`);
    }
  });

  it('E-3  address with a malformed postal code (US, 1234) → 400', async () => {
    expectError(await submitAddress(c01, { address: { ...ADDRESS, postalCode: '1234' } }), 400, 'VALIDATION_ERROR');
  });

  it('E-4  address with an invalid country code (XX) → 400', async () => {
    // "USA" is malformed; "XX" is well-formed but not an assigned ISO 3166-1
    // code (Auth's saved-address rules reject it; Checkout's check is only
    // /^[A-Z]{2}$/, services/checkout/src/validation.ts:99).
    const usa = await submitAddress(c01, { address: { ...ADDRESS, country: 'USA' } });
    expectError(usa, 400, 'VALIDATION_ERROR');
    const xx = await submitAddress(c01, { address: { ...ADDRESS, country: 'XX', postalCode: '35801' } });
    expectError(xx, 400, 'VALIDATION_ERROR');
  });

  it('E-5  address with an over-length field (line1, 201 characters) → 400', async () => {
    expectError(await submitAddress(c01, { address: { ...ADDRESS, line1: 'x'.repeat(201) } }), 400, 'VALIDATION_ERROR');
  });

  it('E-6  outbound calls during E-2 to E-5 → no external address-validation service', () => {
    // Checkout's only outbound HTTP clients are CART-INT-01 and AUTH-INT-01.
    const src = join(FQT_DIR, '..', 'services', 'checkout', 'src');
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
    const callers = files(src)
      .filter((f) => /\bfetchFn\(|\bfetch\(/.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(src.length + 1).replaceAll('\\', '/'))
      .sort();
    expect(callers).toEqual(['carts.ts', 'integrations/address-book.ts']);
    expect(logs('checkout')).not.toMatch(/address[- ]?validation/i);
  });

  it('E-7  C-01 submits a valid new address → moves to payment, address echoed', async () => {
    const res = await submitAddress(c01);
    expectStatus(res, 200);
    expect(res.body).toMatchObject({ nextStep: 'PAYMENT', shippingAddress: ADDRESS });
  });

  it('E-8  summary before choosing payment → 409 CHECKOUT_STEP_OUT_OF_ORDER (PAYMENT)', async () => {
    const res = await summary(c01);
    expectError(res, 409, 'CHECKOUT_STEP_OUT_OF_ORDER');
    expect(res.body.error.details.requiredStep).toBe('PAYMENT');
  });

  // ------------------------------------------------------------ payment step
  it('E-9  payment methods → match PAYMENT_METHODS_ENABLED (card and digital wallet by default)', async () => {
    expect(currentEnv('checkout').PAYMENT_METHODS_ENABLED).toBeUndefined();
    const res = await api('GET', '/checkout/payment-methods', { as: c01 });
    expectStatus(res, 200);
    expect(res.body.paymentMethods.map((m: { method: string }) => m.method)).toEqual(['CARD', 'DIGITAL_WALLET']);
  });

  it('E-10 PAYMENT_METHODS_ENABLED=CARD; C-01 selects DIGITAL_WALLET → 400 VALIDATION_ERROR', async () => {
    try {
      setEnv('checkout', { PAYMENT_METHODS_ENABLED: 'CARD' });
      const methods = await api('GET', '/checkout/payment-methods', { as: c01 });
      expect(methods.body.paymentMethods.map((m: { method: string }) => m.method)).toEqual(['CARD']);
      expectError(await choosePayment(c01, { method: 'DIGITAL_WALLET', token: TOKENS.wallet }), 400, 'VALIDATION_ERROR');
    } finally {
      setEnv('checkout', { PAYMENT_METHODS_ENABLED: null });
    }
  });

  it('E-11 raw card-number fields at the payment step → 400; the number is in no log', async () => {
    const pan = '4111111111111111';
    const res = await api('POST', '/checkout/payment-method', {
      as: c01,
      body: { method: 'CARD', paymentToken: TOKENS.approve, cardNumber: pan, cvv: '123', expiry: '12/30' },
    });
    expectError(res, 400, 'VALIDATION_ERROR');
    for (const service of ['gateway', 'auth', 'product-search', 'cart', 'checkout']) {
      expect(logs(service).includes(pan), `card number in ${service}'s log`).toBe(false);
    }
  });

  it('E-12 CARD with a token containing "invalid" → 422 PAYMENT_TOKEN_INVALID', async () => {
    expectError(await choosePayment(c01, { token: TOKENS.invalid }), 422, 'PAYMENT_TOKEN_INVALID');
  });

  it('E-13 C-01 pays with test card 4242… → shown as Visa ending 4242; no authorize call yet', async () => {
    const before = count(AUTHORIZE);
    const res = await choosePayment(c01, { token: TOKENS.approve });
    expectStatus(res, 200);
    expect(res.body.paymentMethod).toMatchObject({ method: 'CARD', brand: 'VISA', last4: '4242' });
    expect(JSON.stringify(res.body)).not.toContain('4242424242424242');
    expect(count(AUTHORIZE)).toBe(before);
  });

  // ------------------------------------------------------------ review and order
  it('E-14 review page → items, totals, and arithmetic per Checkout ICD Table 6-7; a summaryVersion', async () => {
    const res = await summary(c01);
    expectStatus(res, 200);
    const s = res.body;
    expect(s.summaryVersion).toEqual(expect.any(String));
    let subtotal = 0;
    for (const item of s.items as { quantity: number; unitPrice: string; lineTotal: string }[]) {
      expect(toCents(item.lineTotal), JSON.stringify(item)).toBe(item.quantity * toCents(item.unitPrice));
      subtotal += toCents(item.lineTotal);
    }
    const taxRate = Number(currentEnv('checkout').TAX_RATE ?? '0.08');
    expect(toCents(s.subtotal)).toBe(subtotal);
    expect(toCents(s.tax)).toBe(Math.floor(subtotal * taxRate + 0.5 + 1e-9));
    expect(s.shippingFee).toBe(currentEnv('checkout').SHIPPING_FEE ?? '5.00');
    expect(toCents(s.total)).toBe(toCents(s.subtotal) + toCents(s.tax) + toCents(s.shippingFee));
    c01Version = s.summaryVersion;
  });

  it('E-15 cart changed in a second tab, then place the order → 409 SUMMARY_STALE, no order', async () => {
    const before = ordersOf(c01.id);
    expectStatus(await addToCart(c01, SAMPLE.bananas, 1), 201);
    expectError(await confirm(c01, c01Version), 409, 'SUMMARY_STALE');
    expect(ordersOf(c01.id)).toBe(before);
  });

  it('E-16 C-01 resubmits the address; summary → 409 CHECKOUT_STEP_OUT_OF_ORDER (payment again)', async () => {
    expectStatus(await submitAddress(c01), 200);
    const res = await summary(c01);
    expectError(res, 409, 'CHECKOUT_STEP_OUT_OF_ORDER');
    expect(res.body.error.details.requiredStep).toBe('PAYMENT');
  });

  it('E-17 C-01 redoes payment and review, places the order → 201 with a Location header', async () => {
    const cart = await cartOf(c01);
    c01CartId = cart.cartId;
    c01Lines = cart.items.map((i) => ({ productId: i.productId, quantity: i.quantity }));
    inventoryBefore = Object.fromEntries(c01Lines.map((l) => [l.productId, inventory(l.productId)]));
    expectStatus(await choosePayment(c01), 200);
    const s = await summary(c01);
    expectStatus(s, 200);
    c01Version = s.body.summaryVersion;
    c01Key = randomUUID();
    c01Order = await confirm(c01, c01Version, c01Key);
    expectStatus(c01Order, 201);
    expect(c01Order.body).toMatchObject({ orderId: expect.any(String), status: 'PLACED' });
    expect(c01Order.headers.get('location')).toBe(`/orders/${c01Order.body.orderId}`);
    update((st) => {
      st.orders['C-01'] = c01Order.body.orderId;
      if (st.products['P-PRICE'] && c01Lines.some((l) => l.productId === st.products['P-PRICE'])) {
        st.values['P-PRICE order'] = c01Order.body.orderId;
      }
    });
  });

  it("E-18 C-01's order in the database → PLACED with its items; AUTHORIZED payment = total", () => {
    const id = c01Order.body.orderId as string;
    const record = orderRecord(id);
    expect(record).toMatchObject({ status: 'PLACED', userId: c01.id, paymentStatus: 'AUTHORIZED' });
    expect(record!.amount).toBe(record!.total);
    expect(record!.total).toBe(c01Order.body.total);
    expect(Number(psqlValue(`SELECT count(*) FROM checkout.order_items WHERE order_id = ${lit(id)};`))).toBe(c01Order.body.items.length);
  });

  it('E-19 authorize call vs. the order transaction → authorization came before any write', () => {
    const id = c01Order.body.orderId as string;
    const authorizedAt = epoch(checkoutLines(AUTHORIZE).at(-1)!.at);
    // The transaction's start time: orders.created_at is now() inside it.
    const createdAt = Date.parse(
      psqlValue(`SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM checkout.orders WHERE id = ${lit(id)};`)!,
    );
    // The cluster stamps the log line a few ms after the call returns (more on
    // a busy computer); allow 200 ms.
    expect(authorizedAt, 'authorize logged before the order transaction began').toBeLessThanOrEqual(createdAt + 200);
    // Where the statement log has it (log_statement = all), the INSERT of this
    // order is the line before the DETAIL line that carries its ID.
    const lines = databaseLogs(new Date(authorizedAt - 60_000).toISOString()).split('\n');
    const detail = lines.findIndex((l) => l.includes('DETAIL') && l.includes(id));
    if (detail > 0) {
      const insertAt = epoch(lines[detail - 1]!.split(' ')[0]!);
      expect(authorizedAt).toBeLessThanOrEqual(insertAt + 200);
      note(`authorize ${new Date(authorizedAt).toISOString()} < order INSERT ${new Date(insertAt).toISOString()} (statement log)`);
    } else {
      note(`statement log has no line for order ${id}; compared with orders.created_at only`);
    }
  });

  it('E-20 inventory before and after E-17 → reduced by each ordered quantity', () => {
    const ordered: Record<string, number> = {};
    for (const l of c01Lines) ordered[l.productId] = (ordered[l.productId] ?? 0) + l.quantity;
    for (const [productId, quantity] of Object.entries(ordered)) {
      expect(inventory(productId), productId).toBe(inventoryBefore[productId]! - quantity);
    }
  });

  it('E-21 C-01 opens the cart → empty; the old cart CONVERTED with its lines deleted', async () => {
    expect((await cartOf(c01)).items).toEqual([]);
    const row = psql(
      `SELECT status, (SELECT count(*) FROM cart.cart_items WHERE cart_id = c.id) FROM cart.carts c WHERE c.id = ${lit(c01CartId)};`,
      { readOnly: true },
    )[0];
    expect(row).toEqual(['CONVERTED', '0']);
  });

  it("E-22 Checkout's log → ORDER_CONFIRMATION to C-01's email, after the commit", async () => {
    const id = c01Order.body.orderId as string;
    const [mail] = await waitForOrderEmails({ orderId: id, template: 'ORDER_CONFIRMATION' });
    expect(mail?.to).toBe(c01.email);
    const createdAt = Date.parse(
      psqlValue(`SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM checkout.orders WHERE id = ${lit(id)};`)!,
    );
    expect(epoch(mail!.at)).toBeGreaterThanOrEqual(createdAt);
  });

  // ------------------------------------------------------------ idempotency
  it('E-23 same Idempotency-Key and body again → same 201, Idempotent-Replayed: true, nothing new', async () => {
    const orders = ordersOf(c01.id);
    const authorizations = count(AUTHORIZE);
    const res = await confirm(c01, c01Version, c01Key);
    expectStatus(res, 201);
    expect(res.headers.get('idempotent-replayed')).toBe('true');
    expect(res.body.orderId).toBe(c01Order.body.orderId);
    expect(ordersOf(c01.id)).toBe(orders);
    expect(count(AUTHORIZE)).toBe(authorizations);
  });

  it('E-24 same Idempotency-Key with a different body → 409 IDEMPOTENCY_KEY_REUSED', async () => {
    expectError(await confirm(c01, `${c01Version}-changed`, c01Key), 409, 'IDEMPOTENCY_KEY_REUSED');
  });

  it('E-25 confirmation with no Idempotency-Key → 400', async () => {
    expectError(await api('POST', '/checkout/confirm', { as: c01, body: { summaryVersion: c01Version } }), 400, 'VALIDATION_ERROR');
  });

  // ------------------------------------------------------------ saved addresses
  it('E-26 C-02 checks out with its default saved address → order placed; address copy matches', async () => {
    const c02 = await customer('C-02');
    let addressId = state().values['C-02 default address'];
    if (!addressId) {
      const res = await api('POST', '/auth/addresses', { as: c02, body: { ...ADDRESS, line1: '1 First St', isDefault: true } });
      expectStatus(res, 201);
      addressId = res.body.id as string;
      update((s) => {
        s.values['C-02 default address'] = addressId!;
      });
    }
    await ensureItems(c02);
    const res = await checkout(c02, { savedAddressId: addressId });
    expectStatus(res, 201);
    update((s) => {
      s.orders['C-02'] = res.body.orderId;
    });
    const copy = psql(
      `SELECT s.line1, coalesce(s.line2, ''), s.city, s.region, s.postal_code, s.country, s.source_address_id
         FROM checkout.orders o JOIN checkout.order_shipping_addresses s ON s.id = o.shipping_address_id
        WHERE o.id = ${lit(res.body.orderId)};`,
      { readOnly: true },
    )[0];
    const saved = psql(
      `SELECT line1, coalesce(line2, ''), city, region, postal_code, country, id FROM auth.addresses WHERE id = ${lit(addressId)};`,
      { readOnly: true },
    )[0];
    expect(copy).toEqual(saved);
  });

  it("E-27 C-03 submits C-02's saved address ID → 403 FORBIDDEN", async () => {
    const c03 = await customer('C-03');
    await ensureItems(c03);
    expectError(await submitAddress(c03, { savedAddressId: state().values['C-02 default address'] }), 403, 'FORBIDDEN');
  });

  it('E-28 guest G-01 submits a saved address ID → 400', async () => {
    const token = state().guests['G-01'];
    guest = token ? { cartToken: token } : await newGuest(SAMPLE.cheddar);
    expectError(
      await submitAddress(guest, { savedAddressId: state().values['C-02 default address'] ?? randomUUID(), contactEmail: guestEmail }),
      400,
      'VALIDATION_ERROR',
    );
  });

  // ------------------------------------------------------------ guest checkout
  it('E-29 G-01 checks out as a guest with an address and contact email → 201; order has no user', async () => {
    await ensureItems(guest, SAMPLE.cheddar);
    guestOrder = await checkout(guest, { contactEmail: guestEmail });
    expectStatus(guestOrder, 201);
    expect(orderRecord(guestOrder.body.orderId)).toMatchObject({ status: 'PLACED', userId: '' });
    update((s) => {
      s.orders['G-01'] = guestOrder.body.orderId;
      s.values['G-01 email'] = guestEmail;
      s.guests['G-01'] = guest.cartToken!;
    });
  });

  it("E-30 Checkout's log → ORDER_CONFIRMATION to G-01's contact email", async () => {
    const [mail] = await waitForOrderEmails({ orderId: guestOrder.body.orderId, template: 'ORDER_CONFIRMATION' });
    expect(mail?.to).toBe(guestEmail);
  });

  it('E-31 confirmations compared → account creation offered to G-01, not to C-01', () => {
    expect(guestOrder.body.accountCreationOffer).toEqual({ offered: true, email: guestEmail });
    expect(c01Order.body.accountCreationOffer).toBeNull();
  });

  it('E-32 G-01 accepts the offer and registers → account created', async () => {
    const user = await register(guestEmail, PASSWORD, 'Guest G-01');
    await verify(guestEmail);
    remember('G-01', { email: guestEmail, password: PASSWORD, displayName: 'Guest G-01', id: user.id });
  });

  // ------------------------------------------------------------ payment failures
  // E-34, E-35, E-38, and E-39 are gateway failures that count toward the
  // circuit breaker (5 in 60 s opens it); E-40 waits for it to close again.
  let c05: Customer;
  /** C-05's orders before E-33 (more than 0 if portion E ran before in this run). */
  let c05Orders = 0;

  it('E-33 C-05 pays with 4000 0000 0000 9995 → 402 PAYMENT_DECLINED (INSUFFICIENT_FUNDS); cart unchanged, nothing stored', async () => {
    c05 = await customer('C-05');
    c05Orders = ordersOf(c05.id);
    await clearCart(c05);
    expectStatus(await addToCart(c05, SAMPLE.bananas, 1), 201);
    const before = await cartOf(c05);
    const res = await checkout(c05, { token: TOKENS.declineFunds });
    expectError(res, 402, 'PAYMENT_DECLINED');
    expect(res.body.error.details.declineCategory).toBe('INSUFFICIENT_FUNDS');
    const after = await cartOf(c05);
    expect(after).toMatchObject({ cartId: before.cartId, status: 'ACTIVE', items: before.items });
    expect(ordersOf(c05.id)).toBe(c05Orders);
  });

  it('E-34 C-05 chooses 4000 0000 0000 0119 at the payment step → 502 PAYMENT_GATEWAY_UNAVAILABLE', async () => {
    expectError(await choosePayment(c05, { token: TOKENS.unavailable }), 502, 'PAYMENT_GATEWAY_UNAVAILABLE');
    expect(ordersOf(c05.id)).toBe(c05Orders);
  });

  it('E-35 CARD with a "timeout" token, confirm → 504 PAYMENT_GATEWAY_TIMEOUT; attempt voided; nothing stored', async () => {
    const version = await prepareCheckout(c05, { token: TOKENS.timeout });
    const voids = count(VOID);
    expectError(await confirm(c05, version), 504, 'PAYMENT_GATEWAY_TIMEOUT');
    expect(count(VOID)).toBeGreaterThan(voids);
    expect(ordersOf(c05.id)).toBe(c05Orders);
    expect((await cartOf(c05)).status).toBe('ACTIVE');
  });

  it('E-36 inventory lowered below C-05\'s quantity, then place the order → 409 INSUFFICIENT_INVENTORY naming it; no authorize', async () => {
    pE36 = createProduct({ name: 'FQT E-36 Pears', price: '1.50', inventory: 10 });
    await clearCart(c05);
    expectStatus(await addToCart(c05, pE36, 2), 201);
    const version = await prepareCheckout(c05, { token: TOKENS.approve });
    setInventory(pE36, 1);
    const authorizations = count(AUTHORIZE);
    const res = await confirm(c05, version);
    expectError(res, 409, 'INSUFFICIENT_INVENTORY');
    expect(res.body.error.details.productIds).toContain(pE36);
    expect(count(AUTHORIZE)).toBe(authorizations);
  });

  it('E-37 failure inside the order transaction → rolled back, inventory unchanged, voided, no email', async () => {
    setInventory(pE36, 10);
    const version = await prepareCheckout(c05, { token: TOKENS.approve });
    const voids = count(VOID);
    const emails = orderEmails().filter((e) => e.to === c05.email).length;
    const res = await withFailingWrite('checkout.orders', 'INSERT', () => confirm(c05, version));
    expectError(res, 500);
    expect(inventory(pE36)).toBe(10);
    expect(ordersOf(c05.id)).toBe(c05Orders);
    expect((await cartOf(c05)).status).toBe('ACTIVE');
    expect(count(VOID)).toBeGreaterThan(voids);
    await sleep(1);
    expect(orderEmails().filter((e) => e.to === c05.email).length).toBe(emails);
  });

  it('E-38 stub approves but the answer is lost → 504; void with the attempt key; no order', async () => {
    const version = await prepareCheckout(c05, { token: TOKENS.lostResponse });
    const voids = count(VOID);
    const failedVoids = count(VOID_FAILED);
    expectError(await confirm(c05, version), 504, 'PAYMENT_GATEWAY_TIMEOUT');
    expect(count(VOID)).toBeGreaterThan(voids);
    expect(count(VOID_FAILED)).toBe(failedVoids);
    expect(ordersOf(c05.id)).toBe(c05Orders);
  });

  it('E-39 lost answer and the void fails too → void failure logged; no order, payment, or inventory change', async () => {
    const version = await prepareCheckout(c05, { token: TOKENS.lostResponseVoidFails });
    const failedVoids = count(VOID_FAILED);
    expectError(await confirm(c05, version), 504, 'PAYMENT_GATEWAY_TIMEOUT');
    expect(count(VOID_FAILED)).toBeGreaterThan(failedVoids);
    expect(ordersOf(c05.id)).toBe(c05Orders);
    expect(inventory(pE36)).toBe(10);
  });

  // ------------------------------------------------------------ concurrency
  let raceLoser: ApiResponse | undefined;
  /** Checkout's authorize and void log lines just before E-40's two confirmations. */
  let beforeRace = { authorizations: 0, voids: 0 };

  it('E-40 (setup) wait 31 s for the payment circuit breaker opened by E-34 to E-39 to close', async () => {
    await sleep(31);
  });

  it('E-40 C-03 and C-04 race for P-RACE (inventory 2, 2 each) → one 201, one 409 INSUFFICIENT_INVENTORY', async () => {
    const pRace = namedProduct('P-RACE', { price: '2.50', inventory: 2 }, { reset: true });
    const racers: Record<string, Customer> = { 'C-03': await customer('C-03'), 'C-04': await customer('C-04') };
    const versions: Record<string, string> = {};
    for (const [label, c] of Object.entries(racers)) {
      await clearCart(c);
      expectStatus(await addToCart(c, pRace, 2), 201);
      // A 5 s gateway delay holds both past the cart check, so they meet at
      // the inventory decrement (the plan's "same moment"), even if one
      // confirmation reaches Checkout a few seconds after the other.
      versions[label] = await prepareCheckout(c, { token: 'tok_visa_delay_5s' });
    }
    const labels = Object.keys(racers);
    beforeRace = { authorizations: count(AUTHORIZE), voids: count(VOID) };
    const results = await Promise.all(labels.map((label) => confirm(racers[label]!, versions[label]!)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const winner = labels[results.findIndex((r) => r.status === 201)]!;
    raceLoser = results.find((r) => r.status === 409);
    expectError(raceLoser!, 409, 'INSUFFICIENT_INVENTORY');
    update((s) => {
      s.orders['E-40 winner'] = results.find((r) => r.status === 201)!.body.orderId;
      s.values['E-40 winner'] = winner;
    });
  });

  it("E-41 the losing customer's payment calls → its authorization voided", () => {
    // Since E-40's two confirmations: both authorized (the delay held both
    // past the cart check), and one void, the loser's, after its rolled-back
    // transaction.
    expect(count(AUTHORIZE) - beforeRace.authorizations, 'authorizations').toBe(2);
    expect(count(VOID) - beforeRace.voids, 'voids').toBe(1);
  });

  it("E-42 P-RACE's inventory → 0, never negative", () => {
    expect(inventory(state().products['P-RACE']!)).toBe(0);
  });

  it('E-43 five customers confirm at the same moment → five distinct order IDs', async () => {
    const labels = ['C-01', 'C-02', 'C-03', 'C-04', 'C-05'];
    const pPrice = namedProduct('P-PRICE', { price: '4.00', inventory: 50 });
    if (inventory(pPrice) < 1) setInventory(pPrice, 50);
    const callers: Customer[] = [];
    const versions: string[] = [];
    for (const label of labels) {
      const c = await customer(label);
      await clearCart(c);
      // C-01 buys P-PRICE, so G-33 has an order line to compare with its catalog price.
      expectStatus(await addToCart(c, label === 'C-01' ? pPrice : SAMPLE.bananas, 1), 201);
      callers.push(c);
      versions.push(await prepareCheckout(c));
    }
    const results = await Promise.all(callers.map((c, i) => confirm(c, versions[i]!)));
    for (const r of results) expectStatus(r, 201);
    expect(new Set(results.map((r) => r.body.orderId)).size).toBe(5);
    update((s) => {
      s.values['P-PRICE order'] ??= results[0]!.body.orderId;
    });
  });

  // ------------------------------------------------------------ session expiry
  it('E-44 checkout idles past a short CHECKOUT_SESSION_TTL_SECONDS → 410 CHECKOUT_SESSION_EXPIRED', async () => {
    try {
      setEnv('checkout', { CHECKOUT_SESSION_TTL_SECONDS: '5' });
      await clearCart(c01);
      expectStatus(await addToCart(c01, SAMPLE.bananas, 1), 201);
      expectStatus(await submitAddress(c01), 200);
      expectStatus(await choosePayment(c01), 200);
      await sleep(6);
      expectError(await summary(c01), 410, 'CHECKOUT_SESSION_EXPIRED');
    } finally {
      setEnv('checkout', { CHECKOUT_SESSION_TTL_SECONDS: null });
    }
  });

  it('E-45 the expired checkout session → its payment token discarded', () => {
    const row = psql(
      `SELECT step, payment_token_ref IS NULL FROM checkout.checkout_sessions
        WHERE user_id = ${lit(c01.id)} ORDER BY updated_at DESC LIMIT 1;`,
      { readOnly: true },
    )[0];
    expect(row).toEqual(['EXPIRED', 't']);
  });
});
