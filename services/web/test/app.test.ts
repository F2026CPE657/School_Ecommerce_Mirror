import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.ts';

// A stand-in for dist/, so the tests don't depend on a build.
const distDir = mkdtempSync(join(tmpdir(), 'web-dist-'));
writeFileSync(join(distDir, 'index.html'), '<!doctype html><title>FreshCart</title>');
afterAll(() => rmSync(distDir, { recursive: true, force: true }));

describe('health endpoints', () => {
  it('answers GET /health', async () => {
    const res = await request(createApp(distDir)).get('/health');

    expect(res.status).toBe(200);
    expect(res.text).toBe('ok');
  });

  it('answers GET /ready without a database', async () => {
    const res = await request(createApp(distDir)).get('/ready');

    expect(res.status).toBe(200);
    expect(res.text).toBe('up');
  });
});

describe('static files', () => {
  it('serves index.html at /', async () => {
    const res = await request(createApp(distDir)).get('/');

    expect(res.status).toBe(200);
    expect(res.type).toBe('text/html');
    expect(res.text).toContain('FreshCart');
  });

  it('returns 404 for a missing file', async () => {
    const res = await request(createApp(distDir)).get('/nope.js');

    expect(res.status).toBe(404);
  });
});
