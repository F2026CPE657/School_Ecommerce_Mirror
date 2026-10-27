import express from 'express';
import type { Express, Request, Response } from 'express';

import { createHealthRouter, errorHandler, notFoundHandler } from '@ecommerce/shared';
import type { Db, User } from '@ecommerce/shared';

import { checkHealth } from './services.ts';
import type { Service } from './services.ts';

// API Gateway app: its own health endpoints, an aggregate downstream health
// check, and a placeholder /users route. No SRS functional requirement
// (availability monitoring, SRS §3.6.2, docs/srs.md). It does not yet route
// client requests to the services.

export interface GatewayOptions {
  /** The services the gateway fronts (see servicesFromEnv). */
  services?: Service[];
  /** Injected so tests can stub the downstream services. */
  fetch?: typeof fetch;
}

/**
 * Builds the Express app. The database and downstream services are injected
 * so tests can supply stubs.
 */
export function createApp(db: Db, { services = [], fetch: fetchFn = fetch }: GatewayOptions = {}): Express {
  const app = express();

  app.use(createHealthRouter(db));

  // Every downstream service's liveness and readiness, checked in parallel.
  // 200 if all are live and ready, 503 if any aren't; the body always lists
  // each service's state. Deliberately separate from the gateway's own
  // /health: a Cart outage must not make Kubernetes restart the gateway.
  app.get('/health/services', async (_req: Request, res: Response) => {
    const results = await Promise.all(services.map((service) => checkHealth(service, fetchFn)));
    const ok = results.every((r) => r.live && r.ready);
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', services: results });
  });

  // Placeholder from the project template; no SRS requirement. Reads the
  // template `users` table, not Auth's auth.users.
  app.get('/users', async (_req: Request, res: Response) => {
    const { rows } = await db.query(
      'SELECT id, email, username, created_at, updated_at FROM users ORDER BY id',
    );
    res.json(rows as User[]);
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
