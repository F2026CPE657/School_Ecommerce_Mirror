import { fileURLToPath } from 'node:url';

// The database schema this service owns and the migrations that build it
// (Checkout/Order Service ICD v1.2 §5.2; SDD v1.2 §2.3, §3.3). No SRS functional requirement (SRS v1.2
// §3.4, §3.6.4).

/** The PostgreSQL schema this service owns; its connections' search_path. */
export const SCHEMA = 'checkout';

/** The environment variable holding this service's connection string. */
export const DB_URL_ENV = 'CHECKOUT_DB_URL';

/** NNN_name.up.sql / NNN_name.down.sql, applied by runMigrations at startup. */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));
