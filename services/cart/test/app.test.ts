import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { dbUp } from '@ecommerce/shared/testing';

import { app } from './helpers.ts';

describe('health endpoints', () => {
  // Behavior is covered in packages/shared; this only checks they're mounted.
  it('mounts GET /health', async () => {
    const res = await request(app(dbUp())).get('/health');

    expect(res.status).toBe(200);
    expect(res.text).toBe('ok');
  });

  it('mounts GET /ready', async () => {
    const res = await request(app(dbUp())).get('/ready');

    expect(res.status).toBe(200);
    expect(res.text).toBe('up');
  });
});

describe('unknown routes', () => {
  it('returns 404', async () => {
    const res = await request(app(dbUp())).get('/nope');

    expect(res.status).toBe(404);
  });
});
