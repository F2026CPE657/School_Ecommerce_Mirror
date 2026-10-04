import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import type { Express } from 'express';
import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll } from 'vitest';

import { createPool } from '@ecommerce/shared';

import { createApp } from '../src/app.ts';
import type { AuthConfig, NotificationPayload, Notifier } from '../src/app.ts';

// Shared setup for the STP test files. Each file gets its own throwaway
// database on the dev postgres server, built from .devcontainer/initdb.sql, so
// the tests exercise the real SQL (locks, single-use tokens, revocation)
// rather than a stub.

const INITDB_SQL = new URL('../../../.devcontainer/initdb.sql', import.meta.url);

/** A key pair made once per test file; real deployments use JWT_PRIVATE_KEY/JWT_PUBLIC_KEY. */
export const testKeys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

/** The production defaults (§2, §5), except a cheap bcrypt cost so the suite stays fast. */
export const testConfig: AuthConfig = {
  ...testKeys,
  accessTokenTtlSeconds: 900,
  refreshTokenTtlSeconds: 604_800,
  emailVerificationTtlSeconds: 86_400,
  passwordResetTtlSeconds: 3_600,
  maxLoginFailures: 3,
  lockoutSeconds: 900,
  bcryptRounds: 4,
  // supertest connects from loopback, so X-Forwarded-For sets req.ip.
  trustProxy: 'loopback',
};

export const PASSWORD = 'Str0ng!Pw';

/** Connection string for `database` on the server the PG* variables point at (default: the dev container's postgres). */
function databaseUrl(database: string): string {
  const user = encodeURIComponent(process.env.PGUSER ?? 'devuser');
  const password = encodeURIComponent(process.env.PGPASSWORD ?? 'devpassword');
  const host = process.env.PGHOST ?? 'postgres';
  const port = process.env.PGPORT ?? '5432';
  return `postgres://${user}:${password}@${host}:${port}/${database}`;
}

// Every request gets its own source IP unless a test picks one, so failed
// logins in one test can't trip another test's per-IP lockout.
let ipCounter = Math.floor(Math.random() * 0xfffff);
export function uniqueIp(): string {
  const n = ++ipCounter;
  return `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
}

export function uniqueEmail(): string {
  return `user-${randomUUID().slice(0, 8)}@example.com`;
}

type Method = 'get' | 'post' | 'put' | 'delete';

export interface CallOptions {
  body?: unknown;
  /** Sent as "Authorization: Bearer <token>". */
  token?: string;
  /** Sent as X-Forwarded-For; defaults to a fresh IP. */
  ip?: string;
}

/** A registered (not yet verified) user, with the token from their verification email. */
export interface TestUser {
  id: string;
  email: string;
  password: string;
  displayName: string;
  verificationToken: string;
}

export interface Session {
  accessToken: string;
  refreshToken: string;
}

export interface Harness {
  /** The test database. Valid inside tests and hooks. */
  pool: Pool;
  /** The app, wired to `pool` and a notifier that records into `sent`. */
  app: Express;
  /** Every notification the app has sent, oldest first. */
  sent: NotificationPayload[];
  /** A second app on the same database, with a different notifier. */
  appWithNotifier(notifier: Notifier): Express;
  call(method: Method, path: string, options?: CallOptions): request.Test;
  /** The most recent notification of `template` sent to `to`. */
  lastEmail(to: string, template: NotificationPayload['template']): NotificationPayload | undefined;
  register(overrides?: Partial<Pick<TestUser, 'email' | 'password' | 'displayName'>>): Promise<TestUser>;
  login(user: Pick<TestUser, 'email' | 'password'>): Promise<Session>;
  /** register + login. */
  newUser(): Promise<TestUser & Session>;
}

/**
 * Registers beforeAll/afterAll hooks that create the database `name` (dropping
 * any leftover from an earlier run), load initdb.sql into it, and drop it at
 * the end. Returns the harness the tests use.
 */
export function useAuthHarness(name: string): Harness {
  let pool: Pool | undefined;
  let app: Express | undefined;
  const sent: NotificationPayload[] = [];

  async function admin<T>(fn: (adminPool: Pool) => Promise<T>): Promise<T> {
    const adminPool = createPool(databaseUrl('postgres'));
    try {
      return await fn(adminPool);
    } finally {
      await adminPool.end();
    }
  }

  beforeAll(async () => {
    try {
      await admin(async (db) => {
        await db.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
        await db.query(`CREATE DATABASE "${name}"`);
      });
    } catch (err) {
      throw new Error(
        `The auth tests need Postgres (PGHOST=${process.env.PGHOST ?? 'postgres'}). ` +
          `In the dev container it's started for you; otherwise run: npm run db:up\n${String(err)}`,
      );
    }
    pool = createPool(databaseUrl(name));
    await pool.query(await readFile(INITDB_SQL, 'utf8'));
    app = createApp(pool, { config: testConfig, notifier: { send: (payload) => void sent.push(payload) } });
  });

  afterAll(async () => {
    await pool?.end();
    await admin((db) => db.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
  });

  const harness: Harness = {
    get pool() {
      if (!pool) throw new Error('harness.pool used outside a test');
      return pool;
    },
    get app() {
      if (!app) throw new Error('harness.app used outside a test');
      return app;
    },
    sent,

    appWithNotifier(notifier) {
      return createApp(harness.pool, { config: testConfig, notifier });
    },

    call(method, path, { body, token, ip } = {}) {
      let req = request(harness.app)[method](path).set('X-Forwarded-For', ip ?? uniqueIp());
      if (token) req = req.set('Authorization', `Bearer ${token}`);
      return body === undefined ? req : req.send(body as object);
    },

    lastEmail(to, template) {
      return sent.filter((p) => p.to === to && p.template === template).at(-1);
    },

    async register({ email = uniqueEmail(), password = PASSWORD, displayName = 'Test User' } = {}) {
      const res = await harness.call('post', '/auth/register', { body: { email, password, displayName } });
      if (res.status !== 201) throw new Error(`register failed: ${res.status} ${res.text}`);
      const verificationToken = harness.lastEmail(email.toLowerCase(), 'EMAIL_VERIFICATION')!.data.token;
      return { id: res.body.user.id, email: email.toLowerCase(), password, displayName, verificationToken };
    },

    async login({ email, password }) {
      const res = await harness.call('post', '/auth/login', { body: { email, password } });
      if (res.status !== 200) throw new Error(`login failed: ${res.status} ${res.text}`);
      return { accessToken: res.body.accessToken, refreshToken: res.body.refreshToken };
    },

    async newUser() {
      const user = await harness.register();
      return { ...user, ...(await harness.login(user)) };
    },
  };
  return harness;
}

/** A valid AddressInput body. */
export function addressBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    line1: '1 Main St',
    line2: null,
    city: 'Huntsville',
    region: 'AL',
    postalCode: '35801',
    country: 'US',
    ...overrides,
  };
}
