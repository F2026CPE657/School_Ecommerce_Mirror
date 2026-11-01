// Checkout/Order Service entry point: reads configuration, wires the stub
// integrations, and starts the HTTP server. No SRS functional requirement
// (SRS v1.2, docs/srs.md; configuration via environment variables, §3.5).

import 'dotenv/config';

import { createPool, migrateOnStartup, requireEnv, requirePemEnv, startServer } from '@ecommerce/shared';

import { createApp } from './app.ts';
import { httpCartReader } from './carts.ts';
import { configFromEnv } from './config.ts';
import { httpAddressBook } from './integrations/address-book.ts';
import { createStubNotifier } from './integrations/notifier.ts';
import { createStubPaymentGateway, withResilience } from './integrations/payment-gateway.ts';
import { DB_URL_ENV, MIGRATIONS_DIR, SCHEMA } from './schema.ts';

// Read once at startup, so a bad setting (e.g. TAX_RATE=abc) stops the
// service here instead of on the first checkout.
const config = configFromEnv();

// Required, with no fallback: the service refuses to start without them.
const jwtPublicKey = requirePemEnv('JWT_PUBLIC_KEY');
const internalApiKey = requireEnv('INTERNAL_API_KEY');

// The Payment Gateway and email provider are stubs until real vendor adapters
// exist (see README).
console.warn('checkout: using the STUB payment gateway and email notifier; no real payments are made');

// The service's own schema (SDD v1.2 §2.3): connects with CHECKOUT_DB_URL
// (else the PG* variables) with search_path = checkout, then brings the
// schema up to date with its migrations before serving requests, retrying
// while the database is still starting. A failed migration stops the
// service. The cart and search schemas it also writes (cart.carts,
// cart.cart_items, search.products) are migrated by their own services.
const pool = createPool({ schema: SCHEMA, urlEnv: DB_URL_ENV });
await migrateOnStartup(pool, { schema: SCHEMA, dir: MIGRATIONS_DIR });
const app = createApp(pool, {
  config,
  tokens: { jwtPublicKey },
  // Checkout ICD §5.6.2: every adapter call is bounded by the timeout and the
  // circuit breaker.
  paymentGateway: withResilience(createStubPaymentGateway(), {
    timeoutMs: config.paymentGatewayTimeoutMs,
    failureThreshold: config.paymentGatewayCbFailures,
    windowMs: config.paymentGatewayCbWindowMs,
    openForMs: config.paymentGatewayCbOpenMs,
  }),
  // AUTH-INT-01 (§5.4) and CART-INT-01 (§5.3): X-Internal-Key plus the
  // forwarded customer credential.
  addressBook: httpAddressBook(process.env.AUTH_URL ?? 'http://localhost:3001', internalApiKey),
  cartReader: httpCartReader(process.env.CART_URL ?? 'http://localhost:3003', internalApiKey),
  // CHK-INT-01 (§5.9) accepts this key alone.
  internalApiKey,
  notifier: createStubNotifier(),
});

// Default port is unique per service so they can all run side by side in the
// dev container. Containers override it with PORT=3000.
startServer('checkout', app, pool, Number(process.env.PORT ?? 3004));
