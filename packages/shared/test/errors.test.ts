import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

<<<<<<< HEAD
import { ApiError, errorHandler, notFoundHandler } from '../src/errors.ts';
=======
import { errorHandler, notFoundHandler } from '../src/errors.ts';
>>>>>>> 597eb9f73346dcf17173b1b70800be1eb868c9e5

function app() {
  return express()
    .get('/boom', async () => {
      throw new Error('boom');
    })
<<<<<<< HEAD
    .get('/invalid', async () => {
      throw new ApiError(400, 'VALIDATION_ERROR', 'page must be >= 1', { field: 'page' });
    })
    .get('/missing', async () => {
      throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'Product not found');
    })
=======
>>>>>>> 597eb9f73346dcf17173b1b70800be1eb868c9e5
    .use(notFoundHandler)
    .use(errorHandler);
}

describe('notFoundHandler', () => {
  it('answers unmatched routes with a JSON 404', async () => {
    const res = await request(app()).get('/nope');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not Found' });
  });
});

describe('errorHandler', () => {
  it('turns a rejected async handler into a JSON 500', async () => {
    const res = await request(app()).get('/boom');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal Server Error' });
  });
<<<<<<< HEAD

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
=======
>>>>>>> 597eb9f73346dcf17173b1b70800be1eb868c9e5
});
