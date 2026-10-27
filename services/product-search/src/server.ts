// Product Search Service entry point: reads configuration from environment
// variables and starts the server. No SRS functional requirement (SRS v1.2
// §3.5, docs/srs.md).

import 'dotenv/config';

import { createPool, startServer } from '@ecommerce/shared';

import { createApp } from './app.ts';

// Without it, the Cart Service's product lookups (/internal/*) are rejected.
if (!process.env.SERVICE_JWT_SECRET) {
  console.warn('product-search: SERVICE_JWT_SECRET is not set; /internal/* requests will get 401');
}

// Default port is unique per service so they can all run side by side in the
// dev container. Containers override it with PORT=3000.
const pool = createPool();
startServer(
  'product-search',
  createApp(pool, { serviceJwtSecret: process.env.SERVICE_JWT_SECRET }),
  pool,
  Number(process.env.PORT ?? 3002),
);
