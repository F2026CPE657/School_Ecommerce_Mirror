// Cart Service entry point: reads configuration from environment variables
// and starts the server. No SRS functional requirement (SRS v1.2 §3.5,
// docs/srs.md).

import 'dotenv/config';

import { createPool, startServer } from '@ecommerce/shared';

import { createApp } from './app.ts';
import { httpProductCatalog } from './catalog.ts';

// Without these, bearer tokens and /internal/* are rejected (guests still
// work), and Product Search rejects this service's product lookups.
for (const name of ['JWT_SECRET', 'SERVICE_JWT_SECRET']) {
  if (!process.env[name]) console.warn(`cart: ${name} is not set; requests that need it will get 401`);
}

// Default port is unique per service so they can all run side by side in the
// dev container. Containers override it with PORT=3000.
const pool = createPool();
const app = createApp(pool, {
  catalog: httpProductCatalog(process.env.PRODUCT_SEARCH_URL ?? 'http://localhost:3002', process.env.SERVICE_JWT_SECRET),
  jwtSecret: process.env.JWT_SECRET,
  serviceJwtSecret: process.env.SERVICE_JWT_SECRET,
});
startServer('cart', app, pool, Number(process.env.PORT ?? 3003));
