import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { errorHandler, notFoundHandler } from '../src/errors.ts';

function app() {
  return express()
    .get('/boom', async () => {
      throw new Error('boom');
    })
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
});
