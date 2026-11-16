import cors from 'cors';
import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';

import { CART_SESSION_TOKEN_HEADER, errorHandler, notFoundHandler } from '@ecommerce/shared';

import { DEFAULT_RATE_LIMIT } from './config.ts';
import type { RateLimitConfig } from './config.ts';
import { PROXY_TIMEOUT_MS, proxy, resolveRoute, resolveWebRoute } from './proxy.ts';
import { rateLimiter } from './rate-limit.ts';
import { checkHealth } from './services.ts';
import type { Service } from './services.ts';

// API Gateway app (SDD §4.5.1): the single public entry point (SRS §3.1.1).
// Routes API requests (/api/*) to the four domain services (never
// /internal/*) and rate-limits them per source IP, serves the storefront's
// pages from the web service, sets the CORS policy, and reports its own and
// every service's health (availability monitoring, SRS §3.6.2). No SRS
// functional requirement of its own. TLS is terminated by the server it runs
// in (server.ts).

export interface GatewayOptions {
  /** The services the gateway fronts (see servicesFromEnv). */
  services?: Service[];
  /** Injected so tests can stub the downstream services. */
  fetch?: typeof fetch;
  /** Per-IP limit on routed requests (RATE_LIMIT_MAX / RATE_LIMIT_WINDOW_MS). */
  rateLimit?: RateLimitConfig;
  /** Injected so tests can move the rate-limit clock. */
  now?: () => number;
  /** Downstream request timeout. */
  proxyTimeoutMs?: number;
}

/** Largest request body forwarded; bigger ones get 400 VALIDATION_ERROR. */
export const MAX_BODY_BYTES = '1mb';

/**
 * Builds the Express app. Downstream services, fetch, and the clock are
 * injected so tests can supply stubs. The gateway uses no database.
 */
export function createApp({
  services = [],
  fetch: fetchFn = fetch,
  rateLimit = DEFAULT_RATE_LIMIT,
  now,
  proxyTimeoutMs = PROXY_TIMEOUT_MS,
}: GatewayOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');

  // CORS for the web client: any origin (clients authenticate with bearer
  // tokens, not cookies); the guest cart token header is readable by scripts
  // (D26, Cart ICD §4). Preflight OPTIONS requests are answered here.
  app.use(cors({ exposedHeaders: [CART_SESSION_TOKEN_HEADER] }));

  // The gateway's own liveness and readiness: they describe only this process.
  // /ready has nothing to check -- the gateway has no database (SDD §2.3).
  app.get('/health', (_req: Request, res: Response) => {
    res.type('text/plain').send('ok');
  });
  app.get('/ready', (_req: Request, res: Response) => {
    res.type('text/plain').send('up');
  });

  // Every downstream service's liveness and readiness, checked in parallel.
  // 200 if all are live and ready, 503 if any aren't; the body always lists
  // each service's state. Deliberately separate from the gateway's own
  // /health: a Cart outage must not make Kubernetes restart the gateway.
  app.get('/health/services', async (_req: Request, res: Response) => {
    const results = await Promise.all(services.map((service) => checkHealth(service, fetchFn)));
    const ok = results.every((r) => r.live && r.ready);
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', services: results });
  });

  // Public API routes (/api + proxy.ts ROUTES): rate limit, read the raw
  // body, forward without the /api prefix.
  const routed = express.Router();
  routed.use(
    rateLimiter({ ...rateLimit, now }),
    express.raw({ type: () => true, limit: MAX_BODY_BYTES }),
    proxy(fetchFn, proxyTimeoutMs),
  );
  // The storefront's pages and files (GET/HEAD only): forwarded to the web
  // service as-is. Not rate limited: they're static and the same for everyone,
  // and one page load is several requests, which would eat into the API budget.
  const pages = proxy(fetchFn, proxyTimeoutMs);
  app.use((req: Request, res: Response, next: NextFunction) => {
    const route = resolveRoute(req.originalUrl, services);
    if (route) {
      res.locals.route = route;
      routed(req, res, next);
      return;
    }
    const page = req.method === 'GET' || req.method === 'HEAD' ? resolveWebRoute(req.originalUrl, services) : undefined;
    if (page) {
      res.locals.route = page;
      pages(req, res, next).catch(next);
      return;
    }
    // Anything else -- unrouted /api paths, /internal/*, other methods --
    // falls through to the 404.
    next();
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
