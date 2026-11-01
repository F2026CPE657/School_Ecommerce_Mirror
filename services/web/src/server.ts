import 'dotenv/config';

import { fileURLToPath } from 'node:url';

import { createApp } from './app.ts';

// Default port is unique per service so they can all run side by side in the
// dev container. Containers override it with PORT=3000.
const port = Number(process.env.PORT ?? 3005);
const distDir = fileURLToPath(new URL('../dist', import.meta.url));

const server = createApp(distDir).listen(port, () => {
  console.log(`web listening on http://localhost:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
