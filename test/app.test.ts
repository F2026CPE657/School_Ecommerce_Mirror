import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app.ts';
import type { Db } from '../src/db.ts';

const SAMPLE_USERS = [
  {
    id: 1,
    email: 'dev@example.com',
    username: 'Dev User',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
];

/** A database that answers every query with `rows`. */
function dbUp(rows: unknown[] = []): Db {
  return { query: vi.fn().mockResolvedValue({ rows }) };
}

/** A database that refuses every query, as an unreachable server would. */
function dbDown(): Db {
  return { query: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) };
}

describe('GET /health', () => {
  it('replies with ok', async () => {
    const res = await request(createApp(dbUp())).get('/health');

    expect(res.status).toBe(200);
    expect(res.text).toBe('ok');
  });

  it('does not touch the database', async () => {
    const db = dbUp();
    await request(createApp(db)).get('/health');

    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('GET /db-health', () => {
  it('replies with up when the database responds', async () => {
    const db = dbUp();
    const res = await request(createApp(db)).get('/db-health');

    expect(res.status).toBe(200);
    expect(res.text).toBe('up');
    expect(db.query).toHaveBeenCalledWith('SELECT 1');
  });

  it('replies with down and 503 when the database is unreachable', async () => {
    const res = await request(createApp(dbDown())).get('/db-health');

    expect(res.status).toBe(503);
    expect(res.text).toBe('down');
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
