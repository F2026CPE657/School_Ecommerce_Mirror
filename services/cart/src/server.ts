import 'dotenv/config';

import { createPool, startServer } from '@ecommerce/shared';

import { createApp } from './app.ts';
import { httpProductCatalog } from './catalog.ts';

// Keys in .env files often have their newlines escaped as "\n".
const jwtPublicKey = process.env.JWT_PUBLIC_KEY?.replaceAll('\\n', '\n');
// Without these, bearer tokens and /internal/* are rejected (guests still
// work), and Product Search rejects this service's product lookups.
if (!jwtPublicKey && !process.env.JWT_SECRET) {
  console.warn('cart: neither JWT_PUBLIC_KEY nor JWT_SECRET is set; every bearer token will get 401');
}
if (!process.env.SERVICE_JWT_SECRET) {
  console.warn('cart: SERVICE_JWT_SECRET is not set; /internal/* requests will get 401');
}

// Default port is unique per service so they can all run side by side in the
// dev container. Containers override it with PORT=3000.
const pool = createPool();
const app = createApp(pool, {
  catalog: httpProductCatalog(process.env.PRODUCT_SEARCH_URL ?? 'http://localhost:3002', process.env.SERVICE_JWT_SECRET),
  jwtPublicKey,
  jwtSecret: process.env.JWT_SECRET,
  serviceJwtSecret: process.env.SERVICE_JWT_SECRET,
});
startServer('cart', app, pool, Number(process.env.PORT ?? 3003));
