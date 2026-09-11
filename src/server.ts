import 'dotenv/config';

import { createApp } from './app.ts';
import { createPool } from './db.ts';

const port = Number(process.env.PORT ?? 3000);

const pool = createPool();
const server = createApp(pool).listen(port, () => {
  console.log(`Listening on http://localhost:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => {
      void pool.end().then(() => process.exit(0));
    });
  });
}
