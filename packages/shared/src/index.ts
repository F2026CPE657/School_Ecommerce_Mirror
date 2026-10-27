// Public entry point of the shared library (@ecommerce/shared). No SRS
// functional requirement (shared code, SRS §3.6.4, docs/srs.md).

export { bearerToken, requireServiceToken, signServiceToken, verifyToken } from './auth.ts';
export { createPool } from './db.ts';
export type { Db, User } from './db.ts';
export { ApiError, errorHandler, notFoundHandler } from './errors.ts';
export type { ApiErrorCode } from './errors.ts';
export { createHealthRouter } from './health.ts';
export { startServer } from './server.ts';
