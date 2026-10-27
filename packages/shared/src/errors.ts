import type { NextFunction, Request, Response } from 'express';

// Shared ICD-style error type and Express error/404 handlers. No SRS
// functional requirement (structured errors without internals, SRS §3.6.1,
// docs/srs.md).

/** The error codes the ICDs define for the `{ error: { code, ... } }` body. */
export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'RESOURCE_NOT_FOUND'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  // Cart Service ICD, Table 7-1. (ITEM_NOT_FOUND is not in v1.2, which answers
  // 403 FORBIDDEN for a cart item that does not exist.)
  | 'PRODUCT_NOT_FOUND'
  | 'ITEM_NOT_FOUND'
  | 'CART_NOT_FOUND'
  | 'CART_ALREADY_CONVERTED'
  | 'INSUFFICIENT_INVENTORY'
  | 'DEPENDENCY_UNAVAILABLE'
  // Checkout/Order Service ICD, Table 7-1. (ADDRESS_UNDELIVERABLE is not in
  // v1.2; §5.7 withdraws the address-validation interface.)
  | 'CART_EMPTY'
  | 'CHECKOUT_STEP_OUT_OF_ORDER'
  | 'SUMMARY_STALE'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'CHECKOUT_SESSION_EXPIRED'
  | 'ADDRESS_UNDELIVERABLE'
  | 'PAYMENT_TOKEN_INVALID'
  | 'PAYMENT_DECLINED'
  | 'PAYMENT_GATEWAY_UNAVAILABLE'
  | 'PAYMENT_GATEWAY_TIMEOUT'
  | 'SERVICE_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR';

/**
 * Throw from a route to answer with an ICD-style error body:
 * `{ error: { code, message, details? } }`. errorHandler renders it.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(status: number, code: ApiErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Register after every route: answers anything unmatched with a JSON 404. */
export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({ error: 'Not Found' });
}

/**
 * Register last. Express 5 forwards rejected async handlers here
 * automatically, so routes don't need their own try/catch.
 */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (isBodyParseError(err)) {
    err = new ApiError(400, 'VALIDATION_ERROR', 'Request body must be valid JSON');
  }
  if (err instanceof ApiError) {
    const { code, message, details } = err;
    res.status(err.status).json({ error: details ? { code, message, details } : { code, message } });
    return;
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal Server Error' });
}

/** express.json()'s rejection of a malformed body. */
function isBodyParseError(err: unknown): boolean {
  return (err as { type?: unknown } | null)?.type === 'entity.parse.failed';
}
