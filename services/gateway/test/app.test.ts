import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { dbDown, dbUp } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';

const SAMPLE_USERS = [
  {
    id: 1,
    email: 'dev@example.com',
    username: 'Dev User',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
];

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

describe('GET /users', () => {
  it('returns the rows of the users table', async () => {
    const res = await request(createApp(dbUp(SAMPLE_USERS))).get('/users');

    expect(res.status).toBe(200);
    expect(res.body).toEqual(SAMPLE_USERS);
  });

  it('returns an empty array when the table is empty', async () => {
    const res = await request(createApp(dbUp([]))).get('/users');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns 500 when the query fails', async () => {
    const res = await request(createApp(dbDown())).get('/users');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal Server Error' });
  });
});

describe('unknown routes', () => {
  it('returns 404', async () => {
    const res = await request(createApp(dbUp())).get('/nope');

    expect(res.status).toBe(404);
  });
});
