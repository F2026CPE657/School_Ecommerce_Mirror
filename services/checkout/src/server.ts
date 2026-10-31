import 'dotenv/config';

import { createPool, serviceUrl, startServer } from '@ecommerce/shared';

import { createApp } from './app.ts';
import { configFromEnv } from './config.ts';
import { httpAddressBook } from './integrations/address-book.ts';
import { createStubAddressValidator } from './integrations/address-validation.ts';
import { consoleNotifier } from './integrations/notifier.ts';
import { createStubPaymentGateway, withResilience } from './integrations/payment-gateway.ts';

// Read once at startup, so a bad setting (e.g. TAX_RATE=abc) stops the
// service here instead of on the first checkout.
const config = configFromEnv();

// Keys in .env files often have their newlines escaped as "\n".
const jwtPublicKey = process.env.JWT_PUBLIC_KEY?.replaceAll('\\n', '\n');
if (!jwtPublicKey && !process.env.JWT_SECRET) {
  console.warn('checkout: neither JWT_PUBLIC_KEY nor JWT_SECRET is set; every bearer token will get 401');
}
// Without it, the Auth Service rejects saved-address lookups (AUTH-INT-01).
if (!process.env.SERVICE_JWT_SECRET) {
  console.warn('checkout: SERVICE_JWT_SECRET is not set; saved-address lookups will fail');
}

// The Payment Gateway, address-validation service, and email provider are
// stubs until real vendor adapters exist (see README).
console.warn('checkout: using the STUB payment gateway and address validator; no real payments are made');

const pool = createPool();
const app = createApp(pool, {
  config,
  tokens: { jwtPublicKey, jwtSecret: process.env.JWT_SECRET },
  paymentGateway: withResilience(createStubPaymentGateway(), { timeoutMs: config.paymentGatewayTimeoutMs }),
  addressValidator: createStubAddressValidator(),
  addressBook: httpAddressBook(serviceUrl('auth'), process.env.SERVICE_JWT_SECRET),
  notifier: consoleNotifier,
});

// Default port is unique per service so they can all run side by side in the
// dev container. Containers override it with PORT=3000.
startServer('checkout', app, pool, Number(process.env.PORT ?? 3004));
