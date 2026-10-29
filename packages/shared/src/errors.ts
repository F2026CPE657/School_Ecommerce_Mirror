import type { NextFunction, Request, Response } from 'express';

// Shared ICD error type and Express error/404 handlers used by every service.
// No SRS functional requirement (structured errors without internals, SRS
// §3.6.1, docs/srs.md); envelope per SDD §5.4.

/**
 * Every error code the ICDs define, with its one HTTP status: the union of
 * Auth ICD Table 6-1, Cart ICD Table 7-1, Checkout/Order ICD Table 7-1 and
 * Product Search ICD Table 6-1 (docs/icd/*.md). Each catalog maps a code to
 * exactly one status, and no code has different statuses in different
 * catalogs.
 */
export const ERROR_STATUS = {
  // 400
  VALIDATION_ERROR: 400,
  ONE_TIME_TOKEN_INVALID: 400, // Auth
  // 401
  UNAUTHORIZED: 401,
  INVALID_CREDENTIALS: 401, // Auth
  TOKEN_INVALID: 401, // Auth
  TOKEN_EXPIRED: 401, // Auth
  // 402
  PAYMENT_DECLINED: 402, // Checkout
  // 403
  FORBIDDEN: 403,
  EMAIL_NOT_VERIFIED: 403, // Auth
  // 404
  RESOURCE_NOT_FOUND: 404, // Product Search
  CART_NOT_FOUND: 404, // Cart (CART-INT-01)
  PRODUCT_NOT_FOUND: 404, // Cart
  ORDER_NOT_FOUND: 404, // Checkout (CHK-INT-01)
  // 409
  EMAIL_ALREADY_EXISTS: 409, // Auth
  INSUFFICIENT_INVENTORY: 409, // Cart, Checkout
  CART_ALREADY_CONVERTED: 409, // Cart, Checkout
  CART_EMPTY: 409, // Checkout
  CHECKOUT_STEP_OUT_OF_ORDER: 409, // Checkout
  SUMMARY_STALE: 409, // Checkout
  IDEMPOTENCY_KEY_REUSED: 409, // Checkout
  INVALID_STATUS_TRANSITION: 409, // Checkout (CHK-INT-01)
  // 410
  ONE_TIME_TOKEN_EXPIRED: 410, // Auth
  CHECKOUT_SESSION_EXPIRED: 410, // Checkout
  // 422
  PAYMENT_TOKEN_INVALID: 422, // Checkout
  // 423
  ACCOUNT_LOCKED: 423, // Auth
  // 429
  RATE_LIMITED: 429,
  // 500
  INTERNAL_ERROR: 500,
  // 502
  DEPENDENCY_UNAVAILABLE: 502, // Cart, Checkout
  PAYMENT_GATEWAY_UNAVAILABLE: 502, // Checkout
  // 503
  SERVICE_UNAVAILABLE: 503,
  // 504
  PAYMENT_GATEWAY_TIMEOUT: 504, // Checkout
} as const;

/** An error code from the ICD catalogs. */
export type ErrorCode = keyof typeof ERROR_STATUS;

/**
 * Throw from a route to answer with the ICD error envelope
 * `{ error: { code, message, details } }`; errorHandler renders it. The HTTP
 * status always comes from ERROR_STATUS, so code and status cannot disagree.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = ERROR_STATUS[code];
    this.code = code;
    this.details = details;
  }
}

/** Connection-level failure codes: the database is down or unreachable. */
const DB_UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  '57P01', // admin_shutdown
  '57P03', // cannot_connect_now
]);

/**
 * True when `err` means the database could not be reached, as opposed to a bad
 * query: a connection error code, a SQLSTATE class 08 (connection exception),
 * or node-postgres's pool/connection messages. These answer 503
 * SERVICE_UNAVAILABLE (the request made no change and may be retried, STP
 * TC-INT-006).
 */
export function isDatabaseUnavailable(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && (DB_UNAVAILABLE_CODES.has(code) || code.startsWith('08'))) return true;
  return /ECONNREFUSED|Connection terminated|timeout exceeded when trying to connect/i.test(err.message);
}

/** Register after every route: answers anything unmatched with 404 RESOURCE_NOT_FOUND. */
export function notFoundHandler(_req: Request, res: Response): void {
  sendError(res, new ApiError('RESOURCE_NOT_FOUND', 'The requested resource does not exist.'));
}

/**
 * Register last. Express 5 forwards rejected async handlers here
 * automatically, so routes don't need their own try/catch. Renders:
 * - an ApiError as its own status and envelope;
 * - a request body express.json() could not read (malformed JSON, too large,
 *   bad encoding) as 400 VALIDATION_ERROR;
 * - a database connectivity failure as 503 SERVICE_UNAVAILABLE;
 * - anything else as 500 INTERNAL_ERROR.
 * The envelope always carries a details object, and never stack traces,
 * database error text, or the request body; the real error is logged.
 */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof ApiError) {
    sendError(res, err);
  } else if (isBodyReadError(err)) {
    sendError(res, new ApiError('VALIDATION_ERROR', 'The request body could not be parsed as JSON.'));
  } else if (isDatabaseUnavailable(err)) {
    console.error('Database unavailable:', (err as Error).message);
    sendError(res, new ApiError('SERVICE_UNAVAILABLE', 'Service temporarily unavailable.'));
  } else {
    console.error('Unhandled error:', err);
    sendError(res, new ApiError('INTERNAL_ERROR', 'An unexpected error occurred.'));
  }
}

function sendError(res: Response, { status, code, message, details }: ApiError): void {
  res.status(status).json({ error: { code, message, details } });
}

/** A client error raised by express.json() (body-parser): it sets `type` and a 4xx status. */
export function isBodyReadError(err: unknown): boolean {
  const { type, status } = (err ?? {}) as { type?: unknown; status?: unknown };
  return typeof type === 'string' && typeof status === 'number' && status >= 400 && status < 500;
}
