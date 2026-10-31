import express from 'express';
import type { Express, Request, Response } from 'express';

import { CircuitBreaker, createHealthRouter, createServiceClient, errorHandler, notFoundHandler } from '@ecommerce/shared';
import type { CircuitBreakerOptions, Db, ServiceClient, User } from '@ecommerce/shared';

import { ROUTES, createProxyRouter } from './proxy.ts';
import { checkHealth } from './services.ts';
import type { Service } from './services.ts';

/** How the gateway calls the services it fronts. */
export interface UpstreamOptions extends CircuitBreakerOptions {
  /**
   * Per attempt. Longer than any service's own dependency timeout (Checkout
   * waits up to PAYMENT_GATEWAY_TIMEOUT_MS, 10 s, for the payment gateway),
   * so a service's own timeout error reaches the client rather than ours.
   */
  timeoutMs?: number;
  /** Retries for idempotent requests that couldn't reach the service. */
  retries?: number;
  retryDelayMs?: number;
}

export const DEFAULT_UPSTREAM: Required<Omit<UpstreamOptions, 'now'>> = {
  timeoutMs: 15_000,
  retries: 2,
  retryDelayMs: 100,
  failureThreshold: 5,
  openForMs: 30_000,
};

export interface GatewayOptions {
  /** The services the gateway fronts (see servicesFromEnv). */
  services?: Service[];
  /** Injected so tests can stub the downstream services. */
  fetch?: typeof fetch;
  upstream?: UpstreamOptions;
}

/**
 * Builds the Express app. The database and downstream services are injected
 * so tests can supply stubs.
 */
export function createApp(db: Db, { services = [], fetch: fetchFn = fetch, upstream = {} }: GatewayOptions = {}): Express {
  const app = express();
  const { timeoutMs, retries, retryDelayMs, ...breakerOptions } = { ...DEFAULT_UPSTREAM, ...upstream };

  // One client, and so one circuit breaker, per service.
  const clients = new Map<string, ServiceClient>(
    services.map((service) => [
      service.name,
      createServiceClient({
        service: service.name,
        baseUrl: service.url,
        timeoutMs,
        retries,
        retryDelayMs,
        breaker: new CircuitBreaker(breakerOptions),
        fetch: fetchFn,
      }),
    ]),
  );

  app.use(createHealthRouter(db));

  // Every downstream service's liveness and readiness, checked in parallel.
  // 200 if all are live and ready, 503 if any aren't; the body always lists
  // each service's state, and the state of the gateway's circuit breaker for
  // it. Deliberately separate from the gateway's own /health: a Cart outage
  // must not make Kubernetes restart the gateway.
  app.get('/health/services', async (_req: Request, res: Response) => {
    const results = await Promise.all(
      services.map(async (service) => ({
        ...(await checkHealth(service, fetchFn)),
        circuit: clients.get(service.name)?.breaker.state,
      })),
    );
    const ok = results.every((r) => r.live && r.ready);
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', services: results });
  });

  app.get('/users', async (_req: Request, res: Response) => {
    const { rows } = await db.query(
      'SELECT id, email, username, created_at, updated_at FROM users ORDER BY id',
    );
    res.json(rows as User[]);
  });

  // The public API of every service (see ROUTES). Only the routes of the
  // services configured here are mounted, so a gateway built without
  // services (as in some tests) serves just its own endpoints.
  app.use(createProxyRouter(clients, ROUTES.filter((route) => clients.has(route.service))));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
