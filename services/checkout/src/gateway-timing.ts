import { performance } from 'node:perf_hooks';

import type { Response } from 'express';

// Payment Gateway call timing (Checkout ICD v1.2 §8; STP TC-PERF-003). No SRS
// functional requirement; supports SRS v1.2 (docs/srs.md) §3.6.2 (the
// 2-second checkout target excludes gateway processing time).

/** Times one gateway call; see createGatewayTimer. */
export type GatewayTimer = <T>(res: Response, operation: string, call: () => Promise<T>) => Promise<T>;

/**
 * §8: times each Payment Gateway call, logging it with `log` and adding it to
 * the request's `Server-Timing: gateway;dur=<ms>` header (summed over the
 * request's calls), so gateway processing time can be subtracted when
 * measuring the 2-second checkout target.
 */
export function createGatewayTimer(log: (line: string) => void): GatewayTimer {
  return async (res, operation, call) => {
    const started = performance.now();
    try {
      return await call();
    } finally {
      const elapsed = performance.now() - started;
      const total = ((res.locals.gatewayMs as number | undefined) ?? 0) + elapsed;
      res.locals.gatewayMs = total;
      res.set('Server-Timing', `gateway;dur=${total.toFixed(1)}`);
      log(`checkout: payment gateway ${operation} took ${elapsed.toFixed(1)} ms`);
    }
  };
}
