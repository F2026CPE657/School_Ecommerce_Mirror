// Public entry point of the shared library (@ecommerce/shared). No SRS
// functional requirement (shared code, SRS §3.6.4, docs/srs.md).

export {
  ACCESS_TOKEN_ISSUER,
  AccessTokenError,
  CART_SESSION_TOKEN_HEADER,
  INTERNAL_KEY_HEADER,
  accessToken,
  authenticate,
  authenticateOrThrow,
  bearerToken,
  internalHeaders,
  optionalAccessToken,
  requireAccessToken,
  requireInternalKey,
  unauthorizedOnAnyFailure,
  verifyAccessToken,
} from './auth.ts';
export type {
  AccessTokenClaims,
  AccessTokenContext,
  AccessTokenErrorMapper,
  AccessTokenFailure,
  ForwardedCredentials,
} from './auth.ts';
export { requireEnv, requirePemEnv, unescapePem } from './config.ts';
export { ISO_3166_1_ALPHA_2, isCountryCode } from './countries.ts';
export { createPool, withTransaction } from './db.ts';
export type { Db, DbClient, PoolOptions, TransactionalDb } from './db.ts';
export {
  ApiError,
  ERROR_STATUS,
  errorHandler,
  isBodyReadError,
  isDatabaseUnavailable,
  notFoundHandler,
} from './errors.ts';
export type { ErrorCode } from './errors.ts';
export { createHealthRouter } from './health.ts';
export { loadMigrations, migrateOnStartup, runMigrations } from './migrations.ts';
export type { Migration, MigrationClient, MigrationOptions, MigrationResult, MigrationTarget } from './migrations.ts';
export { TLS_MIN_VERSION, createServer, startServer } from './server.ts';
export type { Closeable, StartServerOptions, TlsOptions } from './server.ts';
