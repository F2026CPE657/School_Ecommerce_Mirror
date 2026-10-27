import 'dotenv/config';

import { createPool, startServer } from '@ecommerce/shared';

import { createApp } from './app.ts';
import { servicesFromEnv } from './services.ts';

// API Gateway entry point. No SRS functional requirement (bootstrap,
// docs/srs.md).

const pool = createPool();
const app = createApp(pool, { services: servicesFromEnv() });
startServer('gateway', app, pool, Number(process.env.PORT ?? 3000));
