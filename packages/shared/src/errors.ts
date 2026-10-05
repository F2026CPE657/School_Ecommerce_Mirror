import type { NextFunction, Request, Response } from 'express';

/** Register after every route: answers anything unmatched with a JSON 404. */
export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({ error: 'Not Found' });
}

/**
 * Register last. Express 5 forwards rejected async handlers here
 * automatically, so routes don't need their own try/catch.
 */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal Server Error' });
}
