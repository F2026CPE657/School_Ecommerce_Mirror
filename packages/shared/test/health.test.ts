import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import type { Db } from '../src/db.ts';
import { createHealthRouter } from '../src/health.ts';
import { dbDown, dbUp } from '../src/testing.ts';

// Shared /health and /ready routes used by every service. Covers STP v1.1
// §13.5 (TC-INT-006, partial); see docs/stp.md.

function appWith(db: Db) {
  return express().use(createHealthRouter(db));
}

// Checks liveness replies ok without touching the database. Not an STP v1.1
// test case.
describe('GET /health', () => {
  it('replies with ok', async () => {
    const res = await request(appWith(dbUp())).get('/health');

    expect(res.status).toBe(200);
    expect(res.text).toBe('ok');
  });

  it('does not touch the database', async () => {
    const db = dbUp();
    await request(appWith(db)).get('/health');

    expect(db.query).not.toHaveBeenCalled();
  });
});

// STP TC-INT-006 (SRS §3.1.3, §3.4 PostgreSQL): Verify that /ready reflects
// database reachability. (partial: 200 "up" when SELECT 1 succeeds, 503 "down"
// when the database is unreachable)
describe('GET /ready', () => {
  it('replies with up when the database responds', async () => {
    const db = dbUp();
    const res = await request(appWith(db)).get('/ready');

    expect(res.status).toBe(200);
    expect(res.text).toBe('up');
    expect(db.query).toHaveBeenCalledWith('SELECT 1');
  });

  it('replies with down and 503 when the database is unreachable', async () => {
    const res = await request(appWith(dbDown())).get('/ready');

    expect(res.status).toBe(503);
    expect(res.text).toBe('down');
  });
});
