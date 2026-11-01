// Cart Service entry point: reads configuration from environment variables
// and starts the server. No SRS functional requirement (SRS v1.2 §3.5,
// docs/srs.md).

import 'dotenv/config';

import { createPool, migrateOnStartup, requireEnv, requirePemEnv, startServer } from '@ecommerce/shared';

import { createApp } from './app.ts';
import { httpProductCatalog } from './catalog.ts';
import { parseGuestCartTtlSeconds } from './config.ts';
import { DB_URL_ENV, MIGRATIONS_DIR, SCHEMA } from './schema.ts';

// Required, with no fallback: the service refuses to start without them.
const jwtPublicKey = requirePemEnv('JWT_PUBLIC_KEY');
const internalApiKey = requireEnv('INTERNAL_API_KEY');
// FR-3.6: guest cart inactivity lifetime; a malformed value stops startup.
const guestCartTtlSeconds = parseGuestCartTtlSeconds(process.env.GUEST_CART_TTL_SECONDS);

// The service's own schema (SDD v1.2 §2.3): connects with CART_DB_URL (else the
// PG* variables) with search_path = cart, then brings the schema up to date
// with its migrations before serving requests, retrying while the database
// is still starting. A failed migration stops the service.
const pool = createPool({ schema: SCHEMA, urlEnv: DB_URL_ENV });
await migrateOnStartup(pool, { schema: SCHEMA, dir: MIGRATIONS_DIR });

// Default port is unique per service so they can all run side by side in the
// dev container. Containers override it with PORT=3000.
const app = createApp(pool, {
  catalog: httpProductCatalog(process.env.PRODUCT_SEARCH_URL ?? 'http://localhost:3002', internalApiKey),
  jwtPublicKey,
  internalApiKey,
  guestCartTtlSeconds,
});
startServer('cart', app, pool, Number(process.env.PORT ?? 3003));
