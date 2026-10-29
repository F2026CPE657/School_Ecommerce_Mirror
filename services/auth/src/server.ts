import 'dotenv/config';

import { createPool, migrateOnStartup, startServer } from '@ecommerce/shared';

import { configFromEnv, consoleNotifier, createApp } from './app.ts';
import { DB_URL_ENV, MIGRATIONS_DIR, SCHEMA } from './schema.ts';

// Auth Service entry point: wires the database, config, and notifier into the
// app and starts it. No SRS functional requirement (bootstrap; configuration
// from the environment per SRS §3.5, docs/srs.md).

// Read once at startup, so a bad setting (e.g. ACCESS_TOKEN_TTL_SECONDS=abc)
// stops the service here instead of on the first request.
const config = configFromEnv();

// The service's own schema (SDD v1.2 §2.3): connects with AUTH_DB_URL (else the
// PG* variables) with search_path = auth, then brings the schema up to date
// with its migrations before serving requests, retrying while the database
// is still starting. A failed migration stops the service.
const pool = createPool({ schema: SCHEMA, urlEnv: DB_URL_ENV });
await migrateOnStartup(pool, { schema: SCHEMA, dir: MIGRATIONS_DIR });

// Default port is unique per service so they can all run side by side in the
// dev container. Containers override it with PORT=3000.
startServer('auth', createApp(pool, { config, notifier: consoleNotifier }), pool, Number(process.env.PORT ?? 3001));
