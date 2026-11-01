// Product Search Service entry point: reads configuration from environment
// variables and starts the server. No SRS functional requirement (SRS v1.2
// §3.5, docs/srs.md).

import 'dotenv/config';

import { createPool, migrateOnStartup, requireEnv, startServer } from '@ecommerce/shared';

import { createApp } from './app.ts';
import { DB_URL_ENV, MIGRATIONS_DIR, SCHEMA } from './schema.ts';

// Required, with no fallback: the service refuses to start without it.
const internalApiKey = requireEnv('INTERNAL_API_KEY');

// The service's own schema (SDD v1.2 §2.3): connects with SEARCH_DB_URL (else the
// PG* variables) with search_path = search, then brings the schema up to date
// with its migrations before serving requests, retrying while the database
// is still starting. A failed migration stops the service.
const pool = createPool({ schema: SCHEMA, urlEnv: DB_URL_ENV });
await migrateOnStartup(pool, { schema: SCHEMA, dir: MIGRATIONS_DIR });

// Default port is unique per service so they can all run side by side in the
// dev container. Containers override it with PORT=3000.
startServer('product-search', createApp(pool, { internalApiKey }), pool, Number(process.env.PORT ?? 3002));
