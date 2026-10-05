import 'dotenv/config';

import { createPool, startServer } from '@ecommerce/shared';

import { createApp } from './app.ts';

// Default port is unique per service so they can all run side by side in the
// dev container. Containers override it with PORT=3000.
const pool = createPool();
startServer('product-search', createApp(pool), pool, Number(process.env.PORT ?? 3002));
