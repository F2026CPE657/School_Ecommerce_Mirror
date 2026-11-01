// npm run db:migrate -- applies (or rolls back) the services' versioned
// schema migrations against the database the PG* variables point at (in the
// dev container: devdb; the db:reset and integrate scripts pass PGDATABASE).
// Each service also applies its own migrations when it starts, so this is
// only needed to prepare a database before (or without) starting them.
//
// Usage:
//   npm run db:migrate                          every service, all pending
//   npm run db:migrate -- up cart               one service
//   npm run db:migrate -- down checkout         roll back checkout's latest
//   npm run db:migrate -- down checkout --steps 2
//
// Services and their schemas (SDD v1.2 §2.3): auth -> auth, product-search ->
// search, cart -> cart, checkout -> checkout. Migrations live in
// services/<service>/migrations as NNN_name.up.sql / NNN_name.down.sql.

import { fileURLToPath } from 'node:url';

import { createPool, runMigrations } from '@ecommerce/shared';

const SERVICES = {
  auth: 'auth',
  'product-search': 'search',
  cart: 'cart',
  checkout: 'checkout',
};

const args = process.argv.slice(2);
const stepsAt = args.indexOf('--steps');
const steps = stepsAt === -1 ? 1 : Number(args.splice(stepsAt, 2)[1]);
const [direction = 'up', only] = args;

if (direction !== 'up' && direction !== 'down') {
  console.error(`usage: db-migrate.mjs [up|down] [${Object.keys(SERVICES).join('|')}] [--steps N]`);
  process.exit(2);
}
if (only !== undefined && !(only in SERVICES)) {
  console.error(`unknown service "${only}"; expected one of: ${Object.keys(SERVICES).join(', ')}`);
  process.exit(2);
}
if (direction === 'down' && only === undefined) {
  console.error('down needs a service name, e.g.: npm run db:migrate -- down checkout');
  process.exit(2);
}

const pool = createPool();
try {
  for (const [service, schema] of Object.entries(SERVICES)) {
    if (only !== undefined && service !== only) continue;
    const dir = fileURLToPath(new URL(`../../services/${service}/migrations`, import.meta.url));
    const { ran } = await runMigrations(pool, { schema, dir, direction, steps });
    const verb = direction === 'up' ? 'applied' : 'rolled back';
    console.log(`${service} (${schema}): ${ran.length > 0 ? `${verb} ${ran.join(', ')}` : 'nothing to do'}`);
  }
} catch (err) {
  console.error(`migration failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
