import type { NextFunction, Request, Response } from 'express';

/** The error codes the ICDs define for the `{ error: { code, ... } }` body. */
export type ApiErrorCode = 'VALIDATION_ERROR' | 'RESOURCE_NOT_FOUND' | 'UNAUTHORIZED';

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
  if (err instanceof ApiError) {
    const { code, message, details } = err;
    res.status(err.status).json({ error: details ? { code, message, details } : { code, message } });
    return;
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal Server Error' });
}
