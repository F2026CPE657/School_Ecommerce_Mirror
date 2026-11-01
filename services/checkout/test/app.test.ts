import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { dbDown, dbUp } from '@ecommerce/shared/testing';
import type { Db, TransactionalDb } from '@ecommerce/shared';

import { buildApp, user } from './helpers.ts';

// App wiring for the Checkout Service: health routes, 404s, and the error
// envelope. Traces to STP v1.1 (docs/stp.md) §13.5 TC-INT-006 (partial) and
// §13.9 TC-REL-001; the remaining blocks are not STP test cases.
// "ICD" in comments and test titles means the Checkout/Order Service ICD
// v1.2 (docs/icd/checkout-order-service.md) unless another version is named.

/** A stub database that can also hand out a "connection" (itself). */
function transactional(db: Db): TransactionalDb {
  return { ...db, connect: async () => ({ ...db, release: () => {} }) };
}

// /health and /ready are mounted. Not an STP v1.1 test case.
describe('health endpoints', () => {
  // Behavior is covered in packages/shared; this only checks they're mounted.
  it('mounts GET /health', async () => {
    const res = await request(buildApp(transactional(dbUp())).app).get('/health');

    expect(res.status).toBe(200);
    expect(res.text).toBe('ok');
  });

  it('mounts GET /ready', async () => {
    const res = await request(buildApp(transactional(dbUp())).app).get('/ready');

    expect(res.status).toBe(200);
    expect(res.text).toBe('up');
  });
});

// Unknown routes return 404 RESOURCE_NOT_FOUND. Not an STP v1.1 test case.
describe('unknown routes', () => {
  it('returns the 404 RESOURCE_NOT_FOUND envelope', async () => {
    const res = await request(buildApp(transactional(dbUp())).app).get('/nope');

    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'RESOURCE_NOT_FOUND', details: {} });
  });
});

describe('error envelope (ICD §7, SDD §5.4)', () => {
  // STP TC-INT-006 (SRS §3.1.3, §3.4): Verify each service connects to its
  // schema, that /ready reflects database reachability, and that after a
  // transient connectivity loss requests return 503 SERVICE_UNAVAILABLE with no
  // partial writes until reconnection. (partial: a request with the database
  // unreachable returns the 503 SERVICE_UNAVAILABLE envelope)
  it('answers 503 SERVICE_UNAVAILABLE when the database is unreachable (ICD §8.1; TC-INT-006)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await request(buildApp(transactional(dbDown())).app).get('/orders').set(user('u'));

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      error: { code: 'SERVICE_UNAVAILABLE', message: 'Service temporarily unavailable.', details: {} },
    });
  });

  // STP TC-REL-001 (SRS §3.6.1): Verify invalid input and internal errors
  // return the structured error envelope without stack traces, database error
  // text, or raw gateway responses.
  it('answers 500 INTERNAL_ERROR without implementation details for anything unexpected', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = { query: vi.fn().mockRejectedValue(new Error('relation "orders" does not exist')) };

    const res = await request(buildApp(transactional(db)).app).get('/orders').set(user('u'));

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.', details: {} } });
  });
});
