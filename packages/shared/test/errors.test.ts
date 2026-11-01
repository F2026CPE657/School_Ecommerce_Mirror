import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, ERROR_STATUS, errorHandler, isDatabaseUnavailable, notFoundHandler } from '../src/errors.ts';

// Shared error handlers used by every service. Covers STP v1.1 §13.9
// (TC-REL-001) and the 503 half of TC-INT-006; see docs/stp.md.

function withCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

function app() {
  return express()
    .use(express.json({ limit: '1kb' }))
    .get('/boom', async () => {
      throw new Error('relation "secret_table" does not exist');
    })
    .get('/db-down', async () => {
      throw withCode('connect ECONNREFUSED 127.0.0.1:5432', 'ECONNREFUSED');
    })
    .get('/invalid', async () => {
      throw new ApiError('VALIDATION_ERROR', 'page must be >= 1', { field: 'page' });
    })
    .get('/missing', async () => {
      throw new ApiError('RESOURCE_NOT_FOUND', 'Product not found');
    })
    .post('/echo', (req, res) => {
      res.json(req.body);
    })
    .use(notFoundHandler)
    .use(errorHandler);
}

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  consoleError.mockRestore();
});

// Checks every ICD code has the status its catalog gives it (Auth ICD Table
// 6-1, Cart ICD Table 7-1, Checkout/Order ICD Table 7-1, Product Search ICD
// Table 6-1). Not an STP v1.1 test case.
describe('ERROR_STATUS', () => {
  it.each([
    [400, ['VALIDATION_ERROR', 'ONE_TIME_TOKEN_INVALID']],
    [401, ['UNAUTHORIZED', 'INVALID_CREDENTIALS', 'TOKEN_INVALID', 'TOKEN_EXPIRED']],
    [402, ['PAYMENT_DECLINED']],
    [403, ['FORBIDDEN', 'EMAIL_NOT_VERIFIED']],
    [404, ['RESOURCE_NOT_FOUND', 'CART_NOT_FOUND', 'PRODUCT_NOT_FOUND', 'ORDER_NOT_FOUND']],
    [
      409,
      [
        'EMAIL_ALREADY_EXISTS',
        'INSUFFICIENT_INVENTORY',
        'CART_ALREADY_CONVERTED',
        'CART_EMPTY',
        'CHECKOUT_STEP_OUT_OF_ORDER',
        'SUMMARY_STALE',
        'IDEMPOTENCY_KEY_REUSED',
        'INVALID_STATUS_TRANSITION',
      ],
    ],
    [410, ['ONE_TIME_TOKEN_EXPIRED', 'CHECKOUT_SESSION_EXPIRED']],
    [422, ['PAYMENT_TOKEN_INVALID']],
    [423, ['ACCOUNT_LOCKED']],
    [429, ['RATE_LIMITED']],
    [500, ['INTERNAL_ERROR']],
    [502, ['DEPENDENCY_UNAVAILABLE', 'PAYMENT_GATEWAY_UNAVAILABLE']],
    [503, ['SERVICE_UNAVAILABLE']],
    [504, ['PAYMENT_GATEWAY_TIMEOUT']],
  ] as const)('maps the %i codes', (status, codes) => {
    const actual = Object.entries(ERROR_STATUS)
      .filter(([, s]) => s === status)
      .map(([code]) => code);
    expect(actual.sort()).toEqual([...codes].sort());
  });

  it('has no codes retired in ICD v1.2', () => {
    expect(Object.keys(ERROR_STATUS)).not.toContain('ITEM_NOT_FOUND');
    expect(Object.keys(ERROR_STATUS)).not.toContain('ADDRESS_UNDELIVERABLE');
  });

  it('gives an ApiError the status of its code and an empty details object by default', () => {
    const err = new ApiError('PAYMENT_GATEWAY_TIMEOUT', 'Payment timed out.');
    expect(err.status).toBe(504);
    expect(err.details).toEqual({});
  });
});

// Checks which errors count as the database being unreachable. Not an STP
// v1.1 test case.
describe('isDatabaseUnavailable', () => {
  it.each([
    ['ECONNREFUSED', withCode('connect ECONNREFUSED', 'ECONNREFUSED')],
    ['ENOTFOUND', withCode('getaddrinfo ENOTFOUND db', 'ENOTFOUND')],
    ['ETIMEDOUT', withCode('connect ETIMEDOUT', 'ETIMEDOUT')],
    ['57P01 admin_shutdown', withCode('terminating connection', '57P01')],
    ['08006 connection_failure', withCode('connection failure', '08006')],
    ['pool connect timeout', new Error('timeout exceeded when trying to connect')],
    ['terminated connection', new Error('Connection terminated unexpectedly')],
  ])('recognises %s', (_name, err) => {
    expect(isDatabaseUnavailable(err)).toBe(true);
  });

  it.each([
    ['a query error', withCode('syntax error at or near "SELEC"', '42601')],
    ['a constraint violation', withCode('duplicate key value', '23505')],
    ['a plain error', new Error('boom')],
    ['a non-error', 'ECONNREFUSED'],
  ])('ignores %s', (_name, err) => {
    expect(isDatabaseUnavailable(err)).toBe(false);
  });
});

// Checks unmatched routes get the 404 RESOURCE_NOT_FOUND envelope. Not an STP
// v1.1 test case.
describe('notFoundHandler', () => {
  it('answers unmatched routes with 404 RESOURCE_NOT_FOUND', async () => {
    const res = await request(app()).get('/nope');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'RESOURCE_NOT_FOUND', message: 'The requested resource does not exist.', details: {} },
    });
  });
});

// STP TC-REL-001 (SRS §3.6.1): Verify invalid input and internal errors return
// the structured error envelope without stack traces, database error text, or
// raw gateway responses.
describe('errorHandler', () => {
  it('turns an unexpected error into 500 INTERNAL_ERROR without its text', async () => {
    const res = await request(app()).get('/boom');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.', details: {} } });
    expect(JSON.stringify(res.body)).not.toContain('secret_table');
    expect(consoleError).toHaveBeenCalled();
  });

  it('renders an ApiError as its status and the ICD envelope', async () => {
    const res = await request(app()).get('/invalid');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: { code: 'VALIDATION_ERROR', message: 'page must be >= 1', details: { field: 'page' } },
    });
  });

  it('always includes a details object', async () => {
    const res = await request(app()).get('/missing');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'RESOURCE_NOT_FOUND', message: 'Product not found', details: {} } });
  });

  it('answers a malformed JSON body with 400 VALIDATION_ERROR', async () => {
    const res = await request(app()).post('/echo').set('Content-Type', 'application/json').send('{"oops"');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: { code: 'VALIDATION_ERROR', message: 'The request body could not be parsed as JSON.', details: {} },
    });
  });

  it('answers an oversized JSON body with 400 VALIDATION_ERROR', async () => {
    const res = await request(app())
      .post('/echo')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ pad: 'x'.repeat(2048) }));

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  // STP TC-INT-006 (SRS §3.6.2): Verify that during transient connectivity
  // loss requests return 503 SERVICE_UNAVAILABLE with no partial writes.
  // (partial: the 503 mapping; each service's tests cover its own routes)
  it('answers a database connectivity failure with 503 SERVICE_UNAVAILABLE', async () => {
    const res = await request(app()).get('/db-down');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      error: { code: 'SERVICE_UNAVAILABLE', message: 'Service temporarily unavailable.', details: {} },
    });
    expect(JSON.stringify(res.body)).not.toContain('5432');
  });
});
