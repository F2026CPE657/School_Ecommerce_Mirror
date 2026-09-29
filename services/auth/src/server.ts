import 'dotenv/config';

import { createPool, startServer } from '@ecommerce/shared';

import { configFromEnv, consoleNotifier, createApp } from './app.ts';

// AUTH_DB_URL (a postgres:// connection string) takes precedence over the PG*
// variables the other services use. The auth schema itself comes from
// .devcontainer/initdb.sql, like every other table.
const pool = createPool(process.env.AUTH_DB_URL);

// Read once at startup, so a bad setting (e.g. ACCESS_TOKEN_TTL_SECONDS=abc)
// stops the service here instead of on the first request.
const config = configFromEnv();

// Default port is unique per service so they can all run side by side in the
// dev container. Containers override it with PORT=3000.
startServer('auth', createApp(pool, { config, notifier: consoleNotifier }), pool, Number(process.env.PORT ?? 3001));
