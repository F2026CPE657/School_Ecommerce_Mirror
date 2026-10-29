import 'dotenv/config';

import { startServer } from '@ecommerce/shared';

import { createApp } from './app.ts';
import { rateLimitFromEnv, tlsFromEnv } from './config.ts';
import { servicesFromEnv } from './services.ts';

// API Gateway entry point (SDD §4.5.1). No SRS functional requirement
// (bootstrap, docs/srs.md). Serves https (TLS 1.2+, SRS §3.1.4) when
// TLS_CERT_PATH and TLS_KEY_PATH are set, plain HTTP otherwise (development
// only). The gateway has no database, so there is no pool to close.

const app = createApp({ services: servicesFromEnv(), rateLimit: rateLimitFromEnv() });
startServer('gateway', app, null, Number(process.env.PORT ?? 3000), { tls: tlsFromEnv() });
