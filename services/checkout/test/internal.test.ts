import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { TransactionalDb } from '@ecommerce/shared';
import { TEST_INTERNAL_API_KEY } from '@ecommerce/shared/testing';

import { PaymentGatewayTimeoutError, PaymentGatewayUnavailableError } from '../src/integrations/payment-gateway.ts';

import { buildApp, confirm, count, createTestDb, get, inventoryOf, seedProduct, seedUserCart, user, walkToReview } from './helpers.ts';
import type { TestDb } from './helpers.ts';

// CHK-INT-01 POST /internal/orders/{orderId}/status (Checkout ICD v1.2 §5.9,
// Table 6-6). Traces to STP v1.1 (docs/stp.md) §13.4 TC-CHK-021, TC-CHK-022,
// TC-CHK-025, §13.5 TC-INT-008, and §13.6 TC-DB-007 (some partial; see each
// test). "ICD" means the Checkout/Order Service ICD v1.2
// (docs/icd/checkout-order-service.md).

let db: TestDb;

// Starting PGlite can be slow when every workspace's tests run at once.
beforeAll(async () => {
  db = await createTestDb();
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
});

const KEY = { 'X-Internal-Key': TEST_INTERNAL_API_KEY };

/**
 * A registered user's order for 2 units of a fresh product (10 in stock
 * before the order), placed through the real checkout flow.
 */
async function placeOrder() {
  const productId = await seedProduct(db, { inventory: 10 });
  const name = `user-int-${randomUUID()}`;
  await seedUserCart(db, name, [{ productId, quantity: 2 }]);
  const built = buildApp(db);
  const headers = user(name);
  const summary = await walkToReview(built.app, headers);
  const placed = await confirm(built.app, headers, summary.summaryVersion);
  if (placed.status !== 201) throw new Error(`confirm: ${placed.status} ${JSON.stringify(placed.body)}`);
  built.notifier.sent.length = 0;
  const { rows } = await db.query('SELECT gateway_reference FROM payments WHERE order_id = $1', [placed.body.orderId]);
  return {
    ...built,
    headers,
    email: `${name}@example.com`,
    productId,
    orderId: placed.body.orderId as string,
    gatewayReference: (rows[0] as { gateway_reference: string }).gateway_reference,
  };
}

function transition(app: Parameters<typeof request>[0], orderId: string, body: unknown, headers: Record<string, string> = KEY) {
  return request(app).post(`/internal/orders/${orderId}/status`).set(headers).send(body as object);
}

async function orderState(orderId: string, productId: string) {
  const { rows: order } = await db.query('SELECT status FROM orders WHERE id = $1', [orderId]);
  const { rows: payment } = await db.query('SELECT status FROM payments WHERE order_id = $1', [orderId]);
  return {
    status: (order[0] as { status: string }).status,
    payment: (payment[0] as { status: string }).status,
    inventory: await inventoryOf(db, productId),
    history: await count(db, 'order_status_history WHERE order_id = $1', [orderId]),
  };
}

describe('POST /internal/orders/{orderId}/status (CHK-INT-01)', () => {
  // STP TC-INT-008 (SRS §3.1.4, §3.6.3): Verify internal endpoints ... reject
  // a missing or wrong X-Internal-Key header with 401 UNAUTHORIZED ... and that
  // PCAT-INT-01 and CHK-INT-01 accept the X-Internal-Key header alone.
  // (partial: CHK-INT-01; the Gateway not routing it is the Gateway's test)
  it('requires X-Internal-Key and needs nothing else (ICD §5.9, §9.5; TC-INT-008)', async () => {
    const { app, orderId, headers } = await placeOrder();

    const missing = await transition(app, orderId, { newStatus: 'PROCESSING' }, {});
    const wrong = await transition(app, orderId, { newStatus: 'PROCESSING' }, { 'X-Internal-Key': 'wrong' });
    const customer = await transition(app, orderId, { newStatus: 'PROCESSING' }, headers);
    // The key is checked before the body is even parsed.
    const unparsed = await request(app)
      .post(`/internal/orders/${orderId}/status`)
      .set('Content-Type', 'application/json')
      .send('{not json');
    const keyAlone = await transition(app, orderId, { newStatus: 'PROCESSING' });

    for (const res of [missing, wrong, customer, unparsed]) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    }
    expect(keyAlone.status).toBe(200);
  });

  // STP TC-CHK-021 (FR-4.14): Verify valid status transitions (PLACED →
  // PROCESSING → SHIPPED → DELIVERED ...) are applied (200 with orderId,
  // status, previousStatus, and updatedAt) and recorded in status history.
  // (partial: the fulfilment path)
  //
  // STP TC-CHK-025 (FR-4.16): Verify ORDER_STATUS_CHANGED is sent to the
  // customer on every status transition.
  //
  // STP TC-CHK-022 (FR-4.17): Verify ... that SHIPPED and DELIVERED make no
  // payment-gateway call. (partial: the no-gateway-call case)
  it('applies PLACED → PROCESSING → SHIPPED → DELIVERED, recording history and emailing each step (FR-4.14, FR-4.16; TC-CHK-021, TC-CHK-025)', async () => {
    const { app, orderId, headers, email, notifier, paymentGateway, productId } = await placeOrder();

    const steps = [];
    for (const [newStatus, reason] of [['PROCESSING', 'picking'], ['SHIPPED', undefined], ['DELIVERED', 'left at door']]) {
      const res = await transition(app, orderId, reason === undefined ? { newStatus } : { newStatus, reason });
      steps.push(res);
    }

    expect(steps.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(steps.map((r) => [r.body.previousStatus, r.body.status])).toEqual([
      ['PLACED', 'PROCESSING'],
      ['PROCESSING', 'SHIPPED'],
      ['SHIPPED', 'DELIVERED'],
    ]);
    for (const res of steps) {
      expect(Object.keys(res.body).sort()).toEqual(['orderId', 'previousStatus', 'status', 'updatedAt']);
      expect(res.body.orderId).toBe(orderId);
      expect(new Date(res.body.updatedAt).toISOString()).toBe(res.body.updatedAt);
    }
    const { rows: history } = await db.query(
      'SELECT from_status, to_status, reason FROM order_status_history WHERE order_id = $1 ORDER BY changed_at',
      [orderId],
    );
    expect(history).toEqual([
      { from_status: null, to_status: 'PLACED', reason: null },
      { from_status: 'PLACED', to_status: 'PROCESSING', reason: 'picking' },
      { from_status: 'PROCESSING', to_status: 'SHIPPED', reason: null },
      { from_status: 'SHIPPED', to_status: 'DELIVERED', reason: 'left at door' },
    ]);
    // CHK-EXT-08 reports the new status and orders.updated_at.
    const status = await get(app, `/orders/${orderId}/status`, headers);
    expect(status.body).toEqual({ orderId, status: 'DELIVERED', statusUpdatedAt: steps[2]?.body.updatedAt });
    // FR-4.16, ICD §5.8: one ORDER_STATUS_CHANGED per transition, to orders.contact_email.
    expect(notifier.sent.map((m) => [m.to, m.template, m.data.previousStatus, m.data.status])).toEqual([
      [email, 'ORDER_STATUS_CHANGED', 'PLACED', 'PROCESSING'],
      [email, 'ORDER_STATUS_CHANGED', 'PROCESSING', 'SHIPPED'],
      [email, 'ORDER_STATUS_CHANGED', 'SHIPPED', 'DELIVERED'],
    ]);
    expect(notifier.sent[0]?.data).toMatchObject({
      orderId,
      items: [{ name: 'Organic Bananas (1 lb)', quantity: 2, lineTotal: '9.98' }],
      total: '15.78',
      currency: 'USD',
    });
    // No payment effect outside cancellation.
    expect(paymentGateway.voids).toEqual([]);
    expect(await orderState(orderId, productId)).toMatchObject({ payment: 'AUTHORIZED', inventory: 8 });
  });

  // STP TC-CHK-022 (FR-4.17): Verify CANCELLED voids the authorization
  // (payment status VOIDED) and restores each ordered product's inventory in
  // the same transaction.
  //
  // STP TC-CHK-021 (FR-4.14): Verify ... PLACED or PROCESSING → CANCELLED
  // [is] applied. (partial: the cancellation transitions)
  it.each([[['CANCELLED']], [['PROCESSING', 'CANCELLED']]])(
    'cancels after %j: voids by orderId, marks the payment VOIDED, restores inventory (FR-4.17; TC-CHK-021, TC-CHK-022)',
    async (path) => {
      const { app, orderId, productId, gatewayReference, paymentGateway, notifier, email } = await placeOrder();
      expect(await inventoryOf(db, productId)).toBe(8);

      let res;
      for (const newStatus of path) res = await transition(app, orderId, { newStatus, reason: 'customer request' });

      expect(res?.status).toBe(200);
      expect(res?.body).toMatchObject({ orderId, status: 'CANCELLED', previousStatus: path.length === 1 ? 'PLACED' : 'PROCESSING' });
      expect(paymentGateway.voids).toEqual([{ orderId, gatewayReference }]);
      expect(await orderState(orderId, productId)).toEqual({
        status: 'CANCELLED',
        payment: 'VOIDED',
        inventory: 10,
        history: 1 + path.length,
      });
      expect(notifier.sent.at(-1)).toMatchObject({
        to: email,
        template: 'ORDER_STATUS_CHANGED',
        data: { status: 'CANCELLED', previousStatus: path.length === 1 ? 'PLACED' : 'PROCESSING' },
      });
    },
  );

  // STP TC-CHK-021 (FR-4.14): Verify ... that invalid transitions return 409
  // INVALID_STATUS_TRANSITION. (partial: the invalid-transition case)
  it.each([
    [[], 'SHIPPED'],
    [[], 'DELIVERED'],
    [['PROCESSING'], 'PROCESSING'],
    [['PROCESSING'], 'DELIVERED'],
    [['PROCESSING', 'SHIPPED'], 'CANCELLED'],
    [['PROCESSING', 'SHIPPED', 'DELIVERED'], 'CANCELLED'],
    [['CANCELLED'], 'PROCESSING'],
  ])('after %j refuses %s with 409 INVALID_STATUS_TRANSITION, changing nothing (Table 6-6; TC-CHK-021)', async (path, newStatus) => {
    const { app, orderId, productId, paymentGateway, notifier } = await placeOrder();
    for (const step of path) await transition(app, orderId, { newStatus: step });
    const before = await orderState(orderId, productId);
    const voids = paymentGateway.voids.length;
    const emails = notifier.sent.length;

    const res = await transition(app, orderId, { newStatus });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STATUS_TRANSITION');
    expect(res.body.error.details).toEqual({ currentStatus: path.at(-1) ?? 'PLACED', newStatus });
    expect(await orderState(orderId, productId)).toEqual(before);
    expect(paymentGateway.voids).toHaveLength(voids);
    expect(notifier.sent).toHaveLength(emails);
  });

  // STP TC-CHK-021 (FR-4.14): Verify ... that any other target status,
  // including PLACED, returns 400 VALIDATION_ERROR. (partial: the 400 cases,
  // with a malformed orderId and reason)
  it.each([
    ['PLACED', { newStatus: 'PLACED' }, 'newStatus'],
    ['an unknown status', { newStatus: 'LOST' }, 'newStatus'],
    ['a lower-case status', { newStatus: 'shipped' }, 'newStatus'],
    ['no newStatus', {}, 'newStatus'],
    ['a reason over 500 characters', { newStatus: 'PROCESSING', reason: 'x'.repeat(501) }, 'reason'],
    ['a non-string reason', { newStatus: 'PROCESSING', reason: 7 }, 'reason'],
    ['an unknown field', { newStatus: 'PROCESSING', note: 'x' }, 'note'],
  ])('returns 400 VALIDATION_ERROR for %s (ICD §5.9; TC-CHK-021)', async (_what, body, field) => {
    const { app, orderId, productId } = await placeOrder();

    const res = await transition(app, orderId, body);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { field } });
    expect((await orderState(orderId, productId)).status).toBe('PLACED');
  });

  // A malformed orderId is 400 on this internal route, and an unknown one is
  // 404 ORDER_NOT_FOUND (ICD §5.9). Not an STP v1.1 test case.
  it('returns 400 for a malformed orderId and 404 ORDER_NOT_FOUND for an unknown one (ICD §5.9)', async () => {
    const { app } = buildApp(db);

    const malformed = await transition(app, 'not-a-uuid', { newStatus: 'PROCESSING' });
    const unknown = await transition(app, randomUUID(), { newStatus: 'PROCESSING' });

    expect(malformed.status).toBe(400);
    expect(malformed.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'orderId' } });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('ORDER_NOT_FOUND');
  });

  // A void that is refused (false), unreachable, or timed out changes nothing:
  // 502 PAYMENT_GATEWAY_UNAVAILABLE or 504 PAYMENT_GATEWAY_TIMEOUT (ICD §5.9).
  // Not an STP v1.1 test case.
  it.each([
    ['is not accepted', async () => false, 502, 'PAYMENT_GATEWAY_UNAVAILABLE'],
    ['is unavailable', async () => {
      throw new PaymentGatewayUnavailableError();
    }, 502, 'PAYMENT_GATEWAY_UNAVAILABLE'],
    ['times out', async () => {
      throw new PaymentGatewayTimeoutError();
    }, 504, 'PAYMENT_GATEWAY_TIMEOUT'],
    ['never answers', () => new Promise<boolean>(() => {}), 504, 'PAYMENT_GATEWAY_TIMEOUT'],
  ])('changes nothing when the void %s (ICD §5.9)', async (_what, voidAuthorization, status, code) => {
    const { app, orderId, productId, paymentGateway, notifier } = await placeOrder();
    paymentGateway.voidAuthorization = voidAuthorization;
    const before = await orderState(orderId, productId);

    const res = await transition(app, orderId, { newStatus: 'CANCELLED' });

    expect(res.status).toBe(status);
    expect(res.body.error.code).toBe(code);
    expect(await orderState(orderId, productId)).toEqual(before);
    expect(before).toMatchObject({ status: 'PLACED', payment: 'AUTHORIZED', inventory: 8 });
    expect(notifier.sent).toEqual([]);
  });

  // STP TC-DB-007 (SRS §3.4): Verify no payment-gateway call is made while a
  // database transaction is open: ... at cancellation, the void precedes
  // BEGIN. (partial: the cancellation case)
  it('voids before BEGIN when cancelling (TC-DB-007)', async () => {
    const events: string[] = [];
    const traced: TransactionalDb = {
      query: (text, values) => db.query(text, values),
      async connect() {
        const client = await db.connect();
        return {
          async query(text, values) {
            const verb = text.trim().split(/\s+/)[0]?.toUpperCase();
            if (verb === 'BEGIN' || verb === 'COMMIT' || verb === 'ROLLBACK') events.push(verb);
            return client.query(text, values);
          },
          release: (err) => client.release(err),
        };
      },
    };
    const { orderId } = await placeOrder();
    const { app, paymentGateway } = buildApp(traced);
    const voidAuthorization = paymentGateway.voidAuthorization.bind(paymentGateway);
    paymentGateway.voidAuthorization = async (req, signal) => {
      events.push('void');
      return voidAuthorization(req, signal);
    };

    const res = await transition(app, orderId, { newStatus: 'CANCELLED' });

    expect(res.status).toBe(200);
    expect(events).toEqual(['void', 'BEGIN', 'COMMIT']);
  });
});
