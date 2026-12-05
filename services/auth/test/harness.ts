import { randomUUID } from 'node:crypto';

import type { PGlite } from '@electric-sql/pglite';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll } from 'vitest';

import { TEST_INTERNAL_API_KEY, createMigratedPGlite, testKeys } from '@ecommerce/shared/testing';

import { createApp } from '../src/app.ts';
import type { AuthConfig, NotificationPayload, Notifier } from '../src/app.ts';
import { MIGRATIONS_DIR, SCHEMA } from '../src/schema.ts';

// Shared setup for the STP test files. Each file gets its own in-memory
// database with the auth schema built by the service's own migrations
// (services/auth/migrations), so the tests exercise the real SQL (locks,
// single-use tokens, revocation) rather than a stub.
//
// The database is PGlite: the real PostgreSQL engine compiled to WebAssembly,
// running inside the test process. That keeps the SQL honest without needing
// a Postgres server, so the suite runs anywhere `npm test` does, including
// the GitLab pipeline. It has one connection, so requests that arrive
// together run one after the other.

/** A key pair made once per test file; real deployments use JWT_PRIVATE_KEY/JWT_PUBLIC_KEY. */
export { testKeys };

/** The X-Internal-Key the test app expects on /internal/* (INTERNAL_API_KEY). */
export const INTERNAL_API_KEY = TEST_INTERNAL_API_KEY;

/** The production defaults (Auth ICD §4.3, §7.4), except a cheap bcrypt cost so the suite stays fast. */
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
  internalApiKey: INTERNAL_API_KEY,
};

export const PASSWORD = 'Str0ng!Pw';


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
  /**
   * Sent as X-Internal-Key. Defaults to the right key for /internal/* paths
   * and to none elsewhere; null sends none.
   */
  internalKey?: string | null;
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
  /** The test database, for setting up and checking rows directly. Valid inside tests and hooks. */
  db: PGlite;
  /** The app, wired to `db` and a notifier that records into `sent`. */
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
  /** Verifies the user's email with the token from their verification email (AUTH-EXT-02). */
  verify(user: Pick<TestUser, 'verificationToken'>): Promise<void>;
  /**
   * register + verify + login. With `verified: false` the email is left
   * unverified, so the profile endpoints return 403 EMAIL_NOT_VERIFIED (FR-1.6).
   */
  newUser(options?: { verified?: boolean }): Promise<TestUser & Session>;
}

/**
 * Registers beforeAll/afterAll hooks that start a fresh in-memory database,
 * apply the auth migrations to it, and close it at the end. Returns the harness the
 * tests use.
 */
export function useAuthHarness(): Harness {
  let db: PGlite | undefined;
  let app: Express | undefined;
  const sent: NotificationPayload[] = [];

  beforeAll(async () => {
    db = await createMigratedPGlite([{ schema: SCHEMA, dir: MIGRATIONS_DIR }]);
    app = createApp(db, { config: testConfig, notifier: { send: (payload) => void sent.push(payload) } });
    // Loading the WebAssembly engine takes a couple of seconds (more on a busy
    // CI runner); 60 s, like every other PGlite setup.
  }, 60_000);

  afterAll(async () => {
    await db?.close();
  });

  const harness: Harness = {
    get db() {
      if (!db) throw new Error('harness.db used outside a test');
      return db;
    },
    get app() {
      if (!app) throw new Error('harness.app used outside a test');
      return app;
    },
    sent,

    appWithNotifier(notifier) {
      return createApp(harness.db, { config: testConfig, notifier });
    },

    call(method, path, { body, token, ip, internalKey } = {}) {
      let req = request(harness.app)[method](path).set('X-Forwarded-For', ip ?? uniqueIp());
      if (token) req = req.set('Authorization', `Bearer ${token}`);
      const key = internalKey === undefined ? (path.startsWith('/internal/') ? INTERNAL_API_KEY : null) : internalKey;
      if (key !== null) req = req.set('X-Internal-Key', key);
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

    async verify({ verificationToken }) {
      const res = await harness.call('post', '/auth/verify', { body: { token: verificationToken } });
      if (res.status !== 200) throw new Error(`verify failed: ${res.status} ${res.text}`);
    },

    async newUser({ verified = true } = {}) {
      const user = await harness.register();
      if (verified) await harness.verify(user);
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
