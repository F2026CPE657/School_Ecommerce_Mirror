import { describe, expect, it } from 'vitest';

import { lit, SAMPLE } from '../lib/catalog.ts';
import { addToCart, checkout, newGuest, orderRecord, TOKENS } from '../lib/checkout.ts';
import type { CheckoutOptions } from '../lib/checkout.ts';
import { customer, emailFor } from '../lib/customers.ts';
import type { Customer } from '../lib/customers.ts';
import { api, expectError, expectStatus, internal } from '../lib/http.ts';
import type { Caller } from '../lib/http.ts';
import { logs, psql } from '../lib/kube.ts';
import { waitForOrderEmails } from '../lib/mail.ts';
import { state, update } from '../lib/state.ts';

// Portion F: Orders Are Tracked and Cancelled (FQT plan Appendix A). Customers
// see their order history, details, and status; support staff (S-01, the driver
// calling CHK-INT-01 with X-Internal-Key) move orders through their lifecycle
// and cancel them, with the payment voided, inventory restored, and the
// customer emailed. Uses the orders portion E placed; any that are missing
// (portion run on its own) are placed here first.

const NO_SUCH_ORDER = '00000000-0000-4000-8000-000000000000';

/** S-01: CHK-INT-01 POST /internal/orders/{orderId}/status. */
function setStatus(orderId: string, newStatus: string, reason?: string) {
  return internal('checkout', 'POST', `/internal/orders/${orderId}/status`, { body: reason ? { newStatus, reason } : { newStatus } });
}

/** Places an order for `caller` with one product in the cart; returns its ID. */
async function placeOrder(caller: Caller, productId: string = SAMPLE.bananas, quantity = 1, o: CheckoutOptions = {}): Promise<string> {
  expectStatus(await addToCart(caller, productId, quantity), 201);
  const res = await checkout(caller, o);
  expectStatus(res, 201);
  return res.body.orderId as string;
}

/** The run's order under `key`, placed now for `who` if portion E didn't leave one. */
async function orderFor(key: string, who: Customer): Promise<string> {
  const existing = state().orders[key];
  if (existing) return existing;
  const id = await placeOrder(who);
  update((s) => {
    s.orders[key] = id;
  });
  return id;
}

/** Each line of an order: product and quantity. */
function orderLines(orderId: string): { productId: string; quantity: number }[] {
  return psql(`SELECT product_id, quantity FROM checkout.order_items WHERE order_id = ${lit(orderId)} ORDER BY position;`, {
    readOnly: true,
  }).map(([productId, quantity]) => ({ productId: productId!, quantity: Number(quantity) }));
}

function inventories(productIds: string[]): Record<string, number> {
  const rows = psql(
    `SELECT id, inventory_count FROM search.products WHERE id IN (${productIds.map(lit).join(', ')});`,
    { readOnly: true },
  );
  return Object.fromEntries(rows.map(([id, n]) => [id!, Number(n)]));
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

/** When the CANCELLED history row was written: the cancellation transaction's start (now()). */
function cancelledAt(orderId: string): number {
  const epoch = psql(
    `SELECT extract(epoch FROM changed_at) FROM checkout.order_status_history
      WHERE order_id = ${lit(orderId)} AND to_status = 'CANCELLED';`,
    { readOnly: true },
  )[0]?.[0];
  return Number(epoch) * 1000;
}

describe('Portion F: Orders Are Tracked and Cancelled', () => {
  // ------------------------------------------------------------ history, detail, status
  it("F-1  C-01 opens Order history → only C-01's orders, newest first", async () => {
    const c1 = await customer('C-01');
    await orderFor('C-01', c1);
    // A second order, so F-2 has more than one page at pageSize 1.
    if (!state().values['C-01 second order']) {
      const id = await placeOrder(c1);
      update((s) => {
        s.values['C-01 second order'] = id;
      });
    }
    const res = await api('GET', '/orders', { as: c1 });
    expectStatus(res, 200);
    const ids = (res.body.orders as { orderId: string }[]).map((o) => o.orderId);
    const owners = psql(`SELECT DISTINCT user_id FROM checkout.orders WHERE id IN (${ids.map(lit).join(', ')});`, { readOnly: true });
    expect(owners).toEqual([[c1.id]]);
    const created = (res.body.orders as { createdAt: string }[]).map((o) => o.createdAt);
    expect(created).toEqual([...created].sort().reverse());
    expect(res.body.totalItems).toBe(Number(psql(`SELECT count(*) FROM checkout.orders WHERE user_id = ${lit(c1.id)};`)[0]![0]));
  });

  it('F-2  next page, then a status filter → paging works; filter shows only that status', async () => {
    const c1 = await customer('C-01');
    const first = await api('GET', '/orders?page=1&pageSize=1', { as: c1 });
    const second = await api('GET', '/orders?page=2&pageSize=1', { as: c1 });
    expectStatus(second, 200);
    expect(second.body.orders).toHaveLength(1);
    expect(second.body.orders[0].orderId).not.toBe(first.body.orders[0].orderId);
    expect(second.body.totalPages).toBe(first.body.totalItems);
    const placed = await api('GET', '/orders?status=PLACED', { as: c1 });
    expectStatus(placed, 200);
    expect(placed.body.orders.length).toBeGreaterThan(0);
    for (const o of placed.body.orders) expect(o.status).toBe('PLACED');
  });

  it('F-3  who each order belongs to → every registered customer\'s order is recorded against that customer', async () => {
    for (const [label, record] of Object.entries(state().customers)) {
      const orderId = state().orders[label];
      if (!orderId) continue;
      const order = orderRecord(orderId)!;
      // G-01's order was placed as a guest, before G-01 registered (E-32).
      expect(order.userId, `${label}'s order`).toBe(label === 'G-01' ? '' : record.id);
    }
  });

  it("F-4  G-01 (registered after a guest order) opens Order history → guest order not listed, still no user", async () => {
    let guestOrder = state().orders['G-01'];
    if (!guestOrder) {
      const contactEmail = emailFor('G-01');
      guestOrder = await placeOrder(await newGuest(SAMPLE.bananas), SAMPLE.apples, 1, { contactEmail });
      update((s) => {
        s.orders['G-01'] = guestOrder!;
        s.values['G-01 email'] = contactEmail;
      });
    }
    const g1 = await customer('G-01');
    const res = await api('GET', '/orders', { as: g1 });
    expectStatus(res, 200);
    expect((res.body.orders as { orderId: string }[]).map((o) => o.orderId)).not.toContain(guestOrder);
    expect(orderRecord(guestOrder)!.userId).toBe('');
  });

  it("F-5  C-01 opens an order's detail → original prices, address copy, card brand and last 4, status history", async () => {
    const c1 = await customer('C-01');
    const orderId = state().orders['C-01']!;
    const res = await api('GET', `/orders/${orderId}`, { as: c1 });
    expectStatus(res, 200);
    const stored = psql(`SELECT unit_price::text FROM checkout.order_items WHERE order_id = ${lit(orderId)} ORDER BY position;`, {
      readOnly: true,
    }).map(([p]) => p);
    expect(res.body.items.map((i: { unitPrice: string }) => i.unitPrice)).toEqual(stored);
    expect(res.body.shippingAddress).toMatchObject({ line1: expect.any(String), city: expect.any(String), country: expect.any(String) });
    expect(res.body.payment).toMatchObject({ method: 'CARD', brand: expect.any(String), last4: expect.stringMatching(/^\d{4}$/) });
    expect(JSON.stringify(res.body.payment)).not.toMatch(/\d{12,}/);
    expect(res.body.statusHistory[0].status).toBe('PLACED');
  });

  it("F-6  C-01 views that order's status → current status shown", async () => {
    const c1 = await customer('C-01');
    const orderId = state().orders['C-01']!;
    const res = await api('GET', `/orders/${orderId}/status`, { as: c1 });
    expectStatus(res, 200);
    expect(res.body).toMatchObject({ orderId, status: orderRecord(orderId)!.status });
  });

  it("F-7  C-03 requests the status of C-01's order → 403 FORBIDDEN", async () => {
    const c3 = await customer('C-03');
    expectError(await api('GET', `/orders/${state().orders['C-01']}/status`, { as: c3 }), 403, 'FORBIDDEN');
  });

  it('F-8  C-03 requests the status of a nonexistent order → the same 403 as F-7', async () => {
    const c3 = await customer('C-03');
    const other = await api('GET', `/orders/${state().orders['C-01']}/status`, { as: c3 });
    const missing = await api('GET', `/orders/${NO_SUCH_ORDER}/status`, { as: c3 });
    expectError(missing, 403, 'FORBIDDEN');
    expect(missing.body).toEqual(other.body);
  });

  it("F-9  no token, status of C-01's order → 401, no order data", async () => {
    const res = await api('GET', `/orders/${state().orders['C-01']}/status`);
    expectError(res, 401, 'UNAUTHORIZED');
    expect(JSON.stringify(res.body)).not.toContain(state().orders['C-01']!);
  });

  // ------------------------------------------------------------ lifecycle (S-01)
  /** C-01's order that F-10 to F-15 move along; a fresh one if E's is no longer PLACED (re-run). */
  async function lifecycleOrder(): Promise<string> {
    const key = 'F lifecycle order';
    if (state().values[key]) return state().values[key]!;
    let id = state().orders['C-01']!;
    if (orderRecord(id)!.status !== 'PLACED') id = await placeOrder(await customer('C-01'));
    update((s) => {
      s.values[key] = id;
    });
    return id;
  }

  async function expectCustomerSees(orderId: string, status: string): Promise<void> {
    const c1 = await customer('C-01');
    const detail = await api('GET', `/orders/${orderId}`, { as: c1 });
    expectStatus(detail, 200);
    expect(detail.body.status).toBe(status);
    expect(detail.body.statusHistory.map((h: { status: string }) => h.status)).toContain(status);
  }

  it('F-10 S-01 moves C-01\'s order PLACED → PROCESSING → 200; C-01 sees Processing in the history', async () => {
    const orderId = await lifecycleOrder();
    const res = await setStatus(orderId, 'PROCESSING', 'Picked for packing');
    expectStatus(res, 200);
    expect(res.body).toMatchObject({ orderId, status: 'PROCESSING', previousStatus: 'PLACED' });
    await expectCustomerSees(orderId, 'PROCESSING');
  });

  it('F-11 S-01 moves it to SHIPPED → 200; C-01 sees Shipped', async () => {
    const orderId = await lifecycleOrder();
    update((s) => {
      s.values['F-11 started'] = new Date().toISOString();
    });
    expectStatus(await setStatus(orderId, 'SHIPPED'), 200);
    await expectCustomerSees(orderId, 'SHIPPED');
  });

  it('F-12 S-01 moves it to DELIVERED → 200; C-01 sees Delivered', async () => {
    const orderId = await lifecycleOrder();
    expectStatus(await setStatus(orderId, 'DELIVERED'), 200);
    await expectCustomerSees(orderId, 'DELIVERED');
  });

  it("F-13 Checkout's log for F-11 and F-12 → no payment-gateway call", () => {
    expect(gatewayCalls(state().values['F-11 started']!)).toEqual([]);
  });

  it("F-14 Checkout's log → three ORDER_STATUS_CHANGED emails to C-01, one per transition", async () => {
    const orderId = await lifecycleOrder();
    const emails = await waitForOrderEmails({ orderId, template: 'ORDER_STATUS_CHANGED' }, 3);
    expect(emails).toHaveLength(3);
    for (const e of emails) expect(e.to.toLowerCase()).toBe(state().customers['C-01']!.email.toLowerCase());
  });

  it("F-15 S-01 requests DELIVERED → CANCELLED on C-01's order → 409 INVALID_STATUS_TRANSITION, unchanged", async () => {
    const orderId = await lifecycleOrder();
    expectError(await setStatus(orderId, 'CANCELLED'), 409, 'INVALID_STATUS_TRANSITION');
    expect(orderRecord(orderId)!.status).toBe('DELIVERED');
  });

  it('F-16 S-01 requests PLACED → SHIPPED on another order → 409 INVALID_STATUS_TRANSITION, unchanged', async () => {
    const orderId = await orderFor('C-02', await customer('C-02'));
    expect(orderRecord(orderId)!.status).toBe('PLACED');
    expectError(await setStatus(orderId, 'SHIPPED'), 409, 'INVALID_STATUS_TRANSITION');
    expect(orderRecord(orderId)!.status).toBe('PLACED');
  });

  it('F-17 S-01 requests a transition on an unknown order ID → 404 ORDER_NOT_FOUND', async () => {
    expectError(await setStatus(NO_SUCH_ORDER, 'PROCESSING'), 404, 'ORDER_NOT_FOUND');
  });

  it('F-18 S-01 sends an invalid status value → 400 VALIDATION_ERROR', async () => {
    const orderId = await orderFor('C-02', await customer('C-02'));
    expectError(await setStatus(orderId, 'LOST_IN_TRANSIT'), 400, 'VALIDATION_ERROR');
    // PLACED is not a target either (Checkout ICD §5.9).
    expectError(await setStatus(orderId, 'PLACED'), 400, 'VALIDATION_ERROR');
  });

  // ------------------------------------------------------------ cancellation
  let c02Before: Record<string, number> = {};
  let cancelStarted = '';

  it("F-19 S-01 cancels C-02's PLACED order → 200; C-02 sees Cancelled", async () => {
    const c2 = await customer('C-02');
    const orderId = await orderFor('C-02', c2);
    c02Before = inventories(orderLines(orderId).map((l) => l.productId));
    cancelStarted = new Date().toISOString();
    const res = await setStatus(orderId, 'CANCELLED', 'Customer asked to cancel');
    expectStatus(res, 200);
    expect(res.body).toMatchObject({ status: 'CANCELLED', previousStatus: 'PLACED' });
    const status = await api('GET', `/orders/${orderId}/status`, { as: c2 });
    expect(status.body.status).toBe('CANCELLED');
  });

  it('F-20 void time vs the cancellation transaction; the payment → void came first; payment VOIDED', () => {
    const orderId = state().orders['C-02']!;
    expect(orderRecord(orderId)!.paymentStatus).toBe('VOIDED');
    const voids = gatewayCalls(cancelStarted).filter((c) => c.op === 'void');
    expect(voids.length, 'void calls logged').toBeGreaterThan(0);
    // The void's log line is written when it returns; the history row's
    // changed_at is the transaction's start (now()). Allow 50 ms for the log
    // pipeline's own timestamping delay.
    const voidStart = voids[0]!.at - voids[0]!.ms;
    // Log lines are timestamped a few ms after they're written; allow 50 ms.
    expect(voidStart - 50).toBeLessThan(cancelledAt(orderId));
    expect(voids[0]!.at).toBeLessThanOrEqual(cancelledAt(orderId) + 50);
  });

  it("F-21 inventory for C-02's order lines → each restored by its ordered quantity", () => {
    const lines = orderLines(state().orders['C-02']!);
    const after = inventories(lines.map((l) => l.productId));
    for (const l of lines) expect(after[l.productId], l.productId).toBe(c02Before[l.productId]! + l.quantity);
  });

  it("F-22 Checkout's log → ORDER_STATUS_CHANGED to C-02", async () => {
    const orderId = state().orders['C-02']!;
    const emails = await waitForOrderEmails({ orderId, template: 'ORDER_STATUS_CHANGED' });
    expect(emails.map((e) => e.to.toLowerCase())).toContain(state().customers['C-02']!.email.toLowerCase());
  });

  // The stub has no outage switch: this order is paid with a token whose
  // first void fails (services/checkout/README.md, void_fails_once).
  let failingVoidOrder = '';
  let failingVoidBefore: Record<string, number> = {};

  it('F-23 order paid with a void_fails_once token, moved to PROCESSING, then CANCELLED → 502 PAYMENT_GATEWAY_UNAVAILABLE, nothing changes', async () => {
    const who = await customer(state().values['E-40 winner'] ?? 'C-03');
    failingVoidOrder = await placeOrder(who, SAMPLE.carrots, 2, { token: TOKENS.voidFailsOnce });
    update((s) => {
      s.orders['F-23 failing void'] = failingVoidOrder;
    });
    expectStatus(await setStatus(failingVoidOrder, 'PROCESSING'), 200);
    failingVoidBefore = inventories([SAMPLE.carrots]);

    expectError(await setStatus(failingVoidOrder, 'CANCELLED'), 502, 'PAYMENT_GATEWAY_UNAVAILABLE');
    expect(orderRecord(failingVoidOrder)).toMatchObject({ status: 'PROCESSING', paymentStatus: 'AUTHORIZED' });
    expect(inventories([SAMPLE.carrots])).toEqual(failingVoidBefore);
  });

  it('F-24 S-01 requests CANCELLED again (the void now succeeds) → cancelled from PROCESSING, payment VOIDED, inventory restored', async () => {
    const res = await setStatus(failingVoidOrder, 'CANCELLED');
    expectStatus(res, 200);
    expect(res.body).toMatchObject({ status: 'CANCELLED', previousStatus: 'PROCESSING' });
    expect(orderRecord(failingVoidOrder)!.paymentStatus).toBe('VOIDED');
    expect(inventories([SAMPLE.carrots])[SAMPLE.carrots]).toBe(failingVoidBefore[SAMPLE.carrots]! + 2);
  });

  it("F-25 S-01 moves G-01's guest order to PROCESSING → ORDER_STATUS_CHANGED to G-01's contact email", async () => {
    const orderId = state().orders['G-01']!;
    expectStatus(await setStatus(orderId, 'PROCESSING'), 200);
    const emails = await waitForOrderEmails({ orderId, template: 'ORDER_STATUS_CHANGED' });
    const contact = state().values['G-01 email'] ?? emailFor('G-01');
    expect(emails.map((e) => e.to.toLowerCase())).toContain(contact.toLowerCase());
  });
});
