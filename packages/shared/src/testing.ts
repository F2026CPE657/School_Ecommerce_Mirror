import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import jwt from 'jsonwebtoken';
import { vi } from 'vitest';

import { ACCESS_TOKEN_ISSUER } from './auth.ts';
import type { Db } from './db.ts';
import { runMigrations } from './migrations.ts';

// Test helpers only; imported as '@ecommerce/shared/testing' so services'
// runtime code never pulls in vitest. No SRS functional requirement
// (docs/srs.md).

/** A database that answers every query with `rows`. */
export function dbUp(rows: unknown[] = []): Db {
  return { query: vi.fn().mockResolvedValue({ rows }) };
}

/** A database that refuses every query, as an unreachable server would. */
export function dbDown(): Db {
  return { query: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) };
}

/** A PEM-encoded RSA key pair, as `npm run keys:generate` makes for JWT_PRIVATE_KEY / JWT_PUBLIC_KEY. */
export interface PemKeyPair {
  privateKey: string;
  publicKey: string;
}

/** A fresh RSA key pair. Generating one takes a noticeable moment; prefer `testKeys`. */
export function generateTestKeyPair(): PemKeyPair {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

/** One key pair per test file, standing in for the Auth Service's signing keys. */
export const testKeys: PemKeyPair = generateTestKeyPair();

/** The INTERNAL_API_KEY the tests configure. */
export const TEST_INTERNAL_API_KEY = 'test-internal-api-key';

export interface TestTokenOptions {
  /** Claims to add or override (e.g. `{ token_type: 'refresh' }`, `{ email: undefined }`). */
  claims?: Record<string, unknown>;
  /** Signing key (default: testKeys.privateKey). */
  privateKey?: string;
  /** Seconds until exp (default 900); negative for an already-expired token. */
  expiresInSeconds?: number;
}

/**
 * An access token as the Auth Service issues it (Auth ICD Table 5-1): RS256,
 * iss freshcart-auth-service, token_type "access", with email and
 * email_verified claims.
 */
export function signTestAccessToken(sub: string, { claims = {}, privateKey = testKeys.privateKey, expiresInSeconds = 900 }: TestTokenOptions = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = {
    sub,
    email: `${sub}@example.com`,
    email_verified: true,
    token_type: 'access',
    iss: ACCESS_TOKEN_ISSUER,
    jti: randomUUID(),
    iat: now,
    exp: now + expiresInSeconds,
    ...claims,
  };
  for (const key of Object.keys(payload)) if (payload[key] === undefined) delete payload[key];
  return jwt.sign(payload, privateKey, { algorithm: 'RS256' });
}

/** One service's schema and the directory of its migrations (e.g. a service's src/schema.ts). */
export interface SchemaMigrations {
  schema: string;
  dir: string;
}

/**
 * A fresh in-memory PostgreSQL (PGlite: the real engine compiled to
 * WebAssembly, in-process) set up the way a deployment is: the database-level
 * setup of .devcontainer/initdb.sql (the pg_trgm extension), then each
 * listed service's migrations applied to its own schema by the same runner
 * the services use at startup. The connection's search_path is then the
 * first schema, then public, as createPool sets it for that service.
 */
export async function createMigratedPGlite(schemas: SchemaMigrations[]): Promise<PGlite> {
  const db = new PGlite({ extensions: { pg_trgm } });
  await db.exec('CREATE EXTENSION IF NOT EXISTS pg_trgm');
  for (const { schema, dir } of schemas) await runMigrations(db, { schema, dir });
  if (schemas[0]) await db.exec(`SET search_path TO ${schemas[0].schema}, public`);
  return db;
}

/**
 * A stable user id (a UUID, as the Auth Service issues in `sub` and the
 * user_id columns hold) for the test user called `name`; the same name always
 * gives the same id, and a UUID is passed through unchanged.
 */
export function testUserId(name: string): string {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(name)) return name;
  const h = createHash('sha256').update(name).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
