import 'dotenv/config';

import { createPool, startServer } from '@ecommerce/shared';

import { createApp } from './app.ts';

const pool = createPool();
startServer('gateway', createApp(pool), pool, Number(process.env.PORT ?? 3000));
