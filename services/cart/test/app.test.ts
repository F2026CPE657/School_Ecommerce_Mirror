import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { dbUp } from '@ecommerce/shared/testing';

import { app, transactional } from './helpers.ts';

// App wiring smoke tests: health endpoints are mounted and unknown routes 404.
// Not traced to an STP v1.1 test case (docs/stp.md §13).

// Checks /health and /ready are mounted. Not an STP v1.1 test case.
describe('health endpoints', () => {
  // Behavior is covered in packages/shared; this only checks they're mounted.
  it('mounts GET /health', async () => {
    const res = await request(app(transactional(dbUp()))).get('/health');

    expect(res.status).toBe(200);
    expect(res.text).toBe('ok');
  });

  it('mounts GET /ready', async () => {
    const res = await request(app(transactional(dbUp()))).get('/ready');

    expect(res.status).toBe(200);
    expect(res.text).toBe('up');
  });
});

// Checks an unknown route returns the 404 RESOURCE_NOT_FOUND envelope. Not an STP v1.1 test case.
describe('unknown routes', () => {
  it('returns the 404 RESOURCE_NOT_FOUND envelope', async () => {
    const res = await request(app(transactional(dbUp()))).get('/nope');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'RESOURCE_NOT_FOUND', message: 'The requested resource does not exist.', details: {} },
    });
  });
});
