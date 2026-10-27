import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { ApiError, errorHandler, notFoundHandler } from '../src/errors.ts';

// Shared error handlers used by every service. Covers STP v1.1 §13.9
// (TC-REL-001, partial); see docs/stp.md.

function app() {
  return express()
    .use(express.json())
    .get('/boom', async () => {
      throw new Error('boom');
    })
    .get('/invalid', async () => {
      throw new ApiError(400, 'VALIDATION_ERROR', 'page must be >= 1', { field: 'page' });
    })
    .get('/missing', async () => {
      throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'Product not found');
    })
    .post('/echo', (req, res) => {
      res.json(req.body);
    })
    .use(notFoundHandler)
    .use(errorHandler);
}

// Checks unmatched routes get a JSON 404. Not an STP v1.1 test case.
describe('notFoundHandler', () => {
  it('answers unmatched routes with a JSON 404', async () => {
    const res = await request(app()).get('/nope');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not Found' });
  });
});

// STP TC-REL-001 (SRS §3.6.1): Verify invalid input and internal errors return
// the structured error envelope without stack traces, database error text, or
// raw gateway responses. (partial: ApiError and malformed JSON render the
// {error: {code, message, details?}} envelope; an unexpected error renders a
// 500 that exposes no error text, though not in the ICD envelope shape)
describe('errorHandler', () => {
  it('turns a rejected async handler into a JSON 500', async () => {
    const res = await request(app()).get('/boom');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal Server Error' });
  });

  it('renders an ApiError as its status and an ICD-style error body', async () => {
    const res = await request(app()).get('/invalid');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: { code: 'VALIDATION_ERROR', message: 'page must be >= 1', details: { field: 'page' } },
    });
  });

  it('leaves details out of the body when an ApiError has none', async () => {
    const res = await request(app()).get('/missing');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'RESOURCE_NOT_FOUND', message: 'Product not found' } });
  });

  it('answers a malformed JSON body with a 400 VALIDATION_ERROR', async () => {
    const res = await request(app()).post('/echo').set('Content-Type', 'application/json').send('{"oops"');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { code: 'VALIDATION_ERROR', message: 'Request body must be valid JSON' } });
  });
});
