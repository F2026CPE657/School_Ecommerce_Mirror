import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { dbUp, testKeys } from '@ecommerce/shared/testing';

import { configFromEnv, createApp as createAuthApp } from '../src/app.ts';
import type { AuthOptions } from '../src/app.ts';

import { testConfig } from './harness.ts';

const createApp = (db: Parameters<typeof createAuthApp>[0], options: AuthOptions = { config: testConfig }) =>
  createAuthApp(db, options);

// Smoke tests that the Auth app mounts the shared health endpoints and answers
// unknown routes with 404, and checks of the startup configuration. Mostly not
// traced to an STP v1.1 test case (docs/stp.md).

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

// Unknown routes return the 404 RESOURCE_NOT_FOUND envelope. Not an STP v1.1 test case.
describe('unknown routes', () => {
  it('returns the 404 RESOURCE_NOT_FOUND envelope', async () => {
    const res = await request(createApp(dbUp())).get('/nope');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'RESOURCE_NOT_FOUND', message: 'The requested resource does not exist.', details: {} },
    });
  });
});

describe('configFromEnv', () => {
  // As a .env file holds it: one line, with the newlines escaped.
  const pem = (key: string) => key.replaceAll('\n', '\\n');
  const env = {
    JWT_PRIVATE_KEY: pem(testKeys.privateKey),
    JWT_PUBLIC_KEY: pem(testKeys.publicKey),
    INTERNAL_API_KEY: 'the-internal-key',
  };

  // STP TC-SEC-009 (SRS §3.5, §3.6.3): Verify signing keys and the internal API
  // key are supplied only through environment variables. (partial: the Auth
  // Service reads them from the environment and refuses to start without them)
  it('reads the key pair (with escaped newlines) and the internal API key from the environment', () => {
    const config = configFromEnv(env);

    expect(config.privateKey).toBe(testKeys.privateKey);
    expect(config.publicKey).toBe(testKeys.publicKey);
    expect(config.internalApiKey).toBe('the-internal-key');
  });

  it.each(['JWT_PRIVATE_KEY', 'JWT_PUBLIC_KEY', 'INTERNAL_API_KEY'])('refuses to start without %s', (name) => {
    expect(() => configFromEnv({ ...env, [name]: '' })).toThrow(name);
  });

  // STP TC-ACC-019 (FR-1.11): Verify the refresh token lifetime (default 7
  // days) exceeds the access token lifetime, is configured separately, and
  // that an expired refresh token returns 401 TOKEN_EXPIRED. (partial: the
  // separate settings and the startup check; the defaults are in
  // stp-security.test.ts, as is the expired token)
  it('reads the access and refresh lifetimes from separate settings', () => {
    const config = configFromEnv({ ...env, ACCESS_TOKEN_TTL_SECONDS: '600', REFRESH_TOKEN_TTL_SECONDS: '7200' });

    expect(config.accessTokenTtlSeconds).toBe(600);
    expect(config.refreshTokenTtlSeconds).toBe(7200);
  });

  // STP TC-ACC-019 (FR-1.11): see above.
  it.each([
    ['equal to', '900', '900'],
    ['shorter than', '900', '600'],
    ['shorter than the default', undefined, '300'],
  ])('refuses to start with a refresh lifetime %s the access lifetime', (_case, access, refresh) => {
    expect(() =>
      configFromEnv({ ...env, ACCESS_TOKEN_TTL_SECONDS: access ?? '', REFRESH_TOKEN_TTL_SECONDS: refresh }),
    ).toThrow('REFRESH_TOKEN_TTL_SECONDS');
  });

  // Throwaway keys only when explicitly allowed (tests, local experiments).
  // Not an STP v1.1 test case.
  it('uses a throwaway key pair only with ALLOW_EPHEMERAL_KEYS=true', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const config = configFromEnv({ INTERNAL_API_KEY: 'k', ALLOW_EPHEMERAL_KEYS: 'true' });

    expect(config.privateKey).toContain('PRIVATE KEY');
    expect(config.publicKey).toContain('PUBLIC KEY');
    expect(warn).toHaveBeenCalled();
    expect(() => configFromEnv({ INTERNAL_API_KEY: 'k', ALLOW_EPHEMERAL_KEYS: 'false' })).toThrow('JWT_PRIVATE_KEY');
    warn.mockRestore();
  });

  // TRUST_PROXY defaults to trusting no proxy, so X-Forwarded-For can't spoof
  // the source IP used for the FR-1.14 per-IP lockout. Not an STP v1.1 test
  // case.
  it.each([
    [undefined, false],
    ['', false],
    ['false', false],
    ['true', true],
    ['uniquelocal', 'uniquelocal'],
  ])('reads TRUST_PROXY=%j as %j', (value, expected) => {
    expect(configFromEnv({ ...env, TRUST_PROXY: value }).trustProxy).toBe(expected);
  });
});
