import 'dotenv/config';

import { createPool, startServer } from '@ecommerce/shared';

import { configFromEnv, consoleNotifier, createApp } from './app.ts';

// Connects with the PG* variables, like every other service. The auth schema
// itself comes from .devcontainer/initdb.sql, like every other table.
const pool = createPool();

// Read once at startup, so a bad setting (e.g. ACCESS_TOKEN_TTL_SECONDS=abc)
// stops the service here instead of on the first request.
const config = configFromEnv();
if (!config.serviceJwtSecret) {
  console.warn('auth: SERVICE_JWT_SECRET is not set; /internal/* requests will get 401');
}

// Default port is unique per service so they can all run side by side in the
// dev container. Containers override it with PORT=3000.
startServer('auth', createApp(pool, { config, notifier: consoleNotifier }), pool, Number(process.env.PORT ?? 3001));
