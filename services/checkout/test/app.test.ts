import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { dbDown, dbUp } from '@ecommerce/shared/testing';
import type { Db } from '@ecommerce/shared';

import type { TransactionalDb } from '../src/db.ts';
import { buildApp, user } from './helpers.ts';

/** A stub database that can also hand out a "connection" (itself). */
function transactional(db: Db): TransactionalDb {
  return { ...db, connect: async () => ({ ...db, release: () => {} }) };
}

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

describe('unknown routes', () => {
  it('returns 404', async () => {
    const res = await request(buildApp(transactional(dbUp())).app).get('/nope');

    expect(res.status).toBe(404);
  });
});

describe('error envelope (ICD §7, SDD §5.4)', () => {
  it('answers 503 SERVICE_UNAVAILABLE when the database is unreachable (ICD §8.1; TC-INT-006)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await request(buildApp(transactional(dbDown())).app).get('/orders').set(user('u'));

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      error: { code: 'SERVICE_UNAVAILABLE', message: 'Service temporarily unavailable.', details: {} },
    });
  });

  it('answers 500 INTERNAL_ERROR without implementation details for anything unexpected', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = { query: vi.fn().mockRejectedValue(new Error('relation "orders" does not exist')) };

    const res = await request(buildApp(transactional(db)).app).get('/orders').set(user('u'));

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.', details: {} } });
  });
});
