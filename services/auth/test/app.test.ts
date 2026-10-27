import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { dbUp } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';

// Smoke tests that the Auth app mounts the shared health endpoints and answers
// unknown routes with 404. Not traced to an STP v1.1 test case (docs/stp.md).

// /health and /ready are mounted. Not an STP v1.1 test case.
describe('health endpoints', () => {
  // Behavior is covered in packages/shared; this only checks they're mounted.
  it('mounts GET /health', async () => {
    const res = await request(createApp(dbUp())).get('/health');

    expect(res.status).toBe(200);
    expect(res.text).toBe('ok');
  });

  it('mounts GET /ready', async () => {
    const res = await request(createApp(dbUp())).get('/ready');

    expect(res.status).toBe(200);
    expect(res.text).toBe('up');
  });
});

// Unknown routes return 404. Not an STP v1.1 test case.
describe('unknown routes', () => {
  it('returns 404', async () => {
    const res = await request(createApp(dbUp())).get('/nope');

    expect(res.status).toBe(404);
  });
});
