import type { NextFunction, Request, Response } from 'express';

import { ApiError } from '@ecommerce/shared';

import { isDatabaseUnavailable } from './db.ts';

// No SRS functional requirement; structured error responses per SRS v1.2
// (docs/srs.md) §3.6.1.
// "ICD" and bare § and Table references here are to the Checkout/Order
// Service ICD v1.2 (docs/icd/checkout-order-service.md).
//
// Constructors for the Error Code Catalog (ICD v1.2 §7, Table 7-1), so routes
// read as `throw cartEmpty()` and the status and code always agree.
// ICD v1.2 gaps: v1.2 adds 502 DEPENDENCY_UNAVAILABLE (Cart or Auth Service
// unreachable) and, for CHK-INT-01 only, 404 ORDER_NOT_FOUND and 409
// INVALID_STATUS_TRANSITION. None of these is raised yet; an unreachable Auth
// Service currently returns 503 SERVICE_UNAVAILABLE.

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

/** §4.2 Ordering: details.requiredStep names the step that must be completed first. */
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
 * Register last. ICD v1.2 §7: renders the uniform error envelope
 * { error: { code, message, details } } (SDD §5.4), always with a details
 * object. Internal details (stack traces, raw database text, raw gateway
 * responses) are never included, and neither is the request body, which may
 * hold payment fields (§9.2).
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
    // Table 7-1 503 SERVICE_UNAVAILABLE, §8.1: the database is temporarily
    // unreachable; the request made no change and may be retried (TC-INT-006).
    console.error('database unavailable:', (err as Error).message);
    const { code, message, details } = serviceUnavailable();
    res.status(503).json({ error: { code, message, details: details ?? {} } });
    return;
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.', details: {} } });
}
