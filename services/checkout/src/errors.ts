import type { NextFunction, Request, Response } from 'express';

import { ApiError } from '@ecommerce/shared';

import { isDatabaseUnavailable } from './db.ts';

// Constructors for the Error Code Catalog (ICD Table 7-1), so routes read as
// `throw cartEmpty()` and every message matches the OpenAPI examples.

export function validationError(message: string, field?: string): ApiError {
  return new ApiError(400, 'VALIDATION_ERROR', message, field ? { field } : {});
}

export function unauthorized(message = 'Authentication required.'): ApiError {
  return new ApiError(401, 'UNAUTHORIZED', message);
}

export function forbidden(): ApiError {
  return new ApiError(403, 'FORBIDDEN', 'Access denied.');
}

export function cartEmpty(): ApiError {
  return new ApiError(409, 'CART_EMPTY', 'Your cart is empty.');
}

/** `requiredStep` names the step the client must complete first. */
export function stepOutOfOrder(requiredStep: 'ADDRESS' | 'PAYMENT' | 'REVIEW'): ApiError {
  const message = {
    ADDRESS: 'Complete the shipping address step first.',
    PAYMENT: 'Complete the payment step first.',
    REVIEW: 'Review your order before confirming.',
  }[requiredStep];
  return new ApiError(409, 'CHECKOUT_STEP_OUT_OF_ORDER', message, { requiredStep });
}

export function sessionExpired(): ApiError {
  return new ApiError(410, 'CHECKOUT_SESSION_EXPIRED', 'Your checkout session has expired.');
}

export function cartAlreadyConverted(): ApiError {
  return new ApiError(409, 'CART_ALREADY_CONVERTED', 'This cart has already been ordered.');
}

export function serviceUnavailable(): ApiError {
  return new ApiError(503, 'SERVICE_UNAVAILABLE', 'Service temporarily unavailable.');
}

/**
 * Register last. Renders the uniform error envelope (SDD §5.4), always with a
 * `details` object, and never includes stack traces, database text, raw
 * gateway responses, or the request body (which may hold payment fields).
 */
export function checkoutErrorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if ((err as { type?: unknown } | null)?.type === 'entity.parse.failed') {
    err = validationError('Request body must be valid JSON.');
  }
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details ?? {} } });
    return;
  }
  if (isDatabaseUnavailable(err)) {
    // No change was made, so the client may retry (OpenAPI ServiceUnavailable).
    console.error('database unavailable:', (err as Error).message);
    const { code, message, details } = serviceUnavailable();
    res.status(503).json({ error: { code, message, details: details ?? {} } });
    return;
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.', details: {} } });
}
