import type { NextFunction, Request, Response } from 'express';

import { ApiError } from '@ecommerce/shared';

import type { RateLimitConfig } from './config.ts';

// Per-source-IP rate limiting for routed client requests (SDD §4.5.1; STP
// TC-SEC-010). No SRS functional requirement (abuse protection, SRS §3.6.3).
// A fixed window per IP, kept in memory: the gateway runs as one replica, so
// no shared store is needed.

interface Window {
  count: number;
  resetAt: number;
}

export interface RateLimiterOptions extends RateLimitConfig {
  /** Injected so tests can move time. */
  now?: () => number;
}

/**
 * Middleware allowing each source IP (req.ip) at most `max` requests per
 * `windowMs`; the next one gets 429 RATE_LIMITED with Retry-After (seconds
 * until the window resets). Every response carries RateLimit-Limit,
 * RateLimit-Remaining, and RateLimit-Reset.
 */
export function rateLimiter({ max, windowMs, now = Date.now }: RateLimiterOptions) {
  const windows = new Map<string, Window>();
  let nextSweep = now() + windowMs;

  return (req: Request, res: Response, next: NextFunction): void => {
    const t = now();
    // Drop lapsed windows now and then, so memory tracks active clients only.
    if (t >= nextSweep) {
      for (const [ip, w] of windows) if (w.resetAt <= t) windows.delete(ip);
      nextSweep = t + windowMs;
    }

    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    let w = windows.get(ip);
    if (!w || w.resetAt <= t) {
      w = { count: 0, resetAt: t + windowMs };
      windows.set(ip, w);
    }
    w.count++;

    const resetSeconds = Math.max(1, Math.ceil((w.resetAt - t) / 1000));
    res.set('RateLimit-Limit', String(max));
    res.set('RateLimit-Remaining', String(Math.max(0, max - w.count)));
    res.set('RateLimit-Reset', String(resetSeconds));

    if (w.count > max) {
      res.set('Retry-After', String(resetSeconds));
      next(new ApiError('RATE_LIMITED', 'Too many requests. Try again later.'));
      return;
    }
    next();
  };
}
