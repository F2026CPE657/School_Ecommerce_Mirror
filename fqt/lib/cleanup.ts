import { inventory, removeTestProducts, SAMPLE, setInventory } from './catalog.ts';
import { kubectl, psql, scale, setEnv, stopStrayForwards } from './kube.ts';

// Puts back what a run stopped partway (Ctrl+C, a closed terminal, a laptop
// that slept) can leave behind, since its own clean-up never ran: settings a
// step changed, services it stopped, a forced-failure trigger in the database,
// statement logging, test products, and port-forwards. Runs at the start of
// every run and in npm run fqt:prepare / fqt:restore. Changes only what
// differs from the deployed state, so on a clean deployment it does nothing.

/**
 * Settings single steps change, at their deployed values (null: not set, so
 * the service's default applies). The run-wide settings are in config.ts.
 */
const STEP_SETTINGS: Readonly<Record<string, Readonly<Record<string, string | null>>>> = {
  // B-24's short lifetimes and lockout, A-7 (LOCKOUT_SECONDS), G-10.
  auth: {
    ACCESS_TOKEN_TTL_SECONDS: null,
    REFRESH_TOKEN_TTL_SECONDS: null,
    EMAIL_VERIFICATION_TTL_SECONDS: null,
    PASSWORD_RESET_TTL_SECONDS: null,
    LOCKOUT_SECONDS: null,
  },
  // D-26 and A-7, as k8s/base/cart.yaml sets them.
  cart: {
    GUEST_CART_TTL_SECONDS: '86400',
    CART_DB_URL: 'postgres://$(PGUSER):$(PGPASSWORD)@$(PGHOST):$(PGPORT)/$(PGDATABASE)',
  },
  // E-10 and E-44.
  checkout: { PAYMENT_METHODS_ENABLED: null, CHECKOUT_SESSION_TTL_SECONDS: null },
};

/** Everything the deployment runs, one replica each (k8s/base); the Gateway and database first. */
const WORKLOADS = [
  'deployment/gateway',
  'statefulset/postgres',
  'deployment/auth',
  'deployment/product-search',
  'deployment/cart',
  'deployment/checkout',
  'deployment/web',
];

/** Puts the deployment back as described above; returns what it had to fix. */
export function cleanUpAfterStoppedRun(): string[] {
  const fixed: string[] = [];

  const forwards = stopStrayForwards();
  if (forwards > 0) fixed.push(`stopped ${forwards} leftover port-forward(s)`);

  for (const workload of WORKLOADS) {
    const replicas = kubectl(['get', workload, '-o', 'jsonpath={.spec.replicas}']).trim();
    if (replicas !== '1') {
      scale(workload, 1);
      fixed.push(`${workload} scaled back to 1`);
    }
  }

  for (const [deployment, vars] of Object.entries(STEP_SETTINGS)) {
    if (setEnv(deployment, vars)) fixed.push(`${deployment} settings put back`);
  }

  // Forced-failure triggers (lib/checkout.ts withFailingWrite) and their functions.
  const drops = psql(
    `SELECT format('DROP TRIGGER IF EXISTS %I ON %I.%I;', t.tgname, n.nspname, c.relname)
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE t.tgname LIKE 'fqt\\_fail\\_%'
     UNION ALL
     SELECT format('DROP FUNCTION IF EXISTS %I.%I();', n.nspname, p.proname)
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.proname LIKE 'fqt\\_fail\\_%';`,
    { readOnly: true },
  ).map((row) => row[0]!);
  if (drops.length > 0) {
    psql(drops.join('\n'));
    fixed.push(`removed ${drops.length} forced-failure trigger(s) and function(s)`);
  }

  // Statement logging (portions E to G) and G-35's log prefix.
  const logSettings = psql(
    `SELECT count(*) FROM pg_file_settings WHERE name IN ('log_statement', 'log_line_prefix') AND sourcefile LIKE '%postgresql.auto.conf';`,
    { readOnly: true },
  )[0]?.[0];
  if (logSettings !== '0') {
    psql('ALTER SYSTEM RESET log_statement;\nALTER SYSTEM RESET log_line_prefix;\nSELECT pg_reload_conf();');
    fixed.push('database statement logging turned off');
  }

  const products = removeTestProducts();
  if (products > 0) fixed.push(`removed ${products} leftover test product(s)`);

  return fixed;
}

/** The sample products the run buys, with their stock in the sample catalog (002_sample_catalog). */
const SAMPLE_STOCK: Readonly<Record<string, number>> = {
  [SAMPLE.bananas]: 150,
  [SAMPLE.apples]: 80,
  [SAMPLE.carrots]: 60,
  [SAMPLE.milk]: 30,
  [SAMPLE.cheddar]: 40,
  [SAMPLE.sourdough]: 20,
};

/**
 * Each run buys some of the sample products. Without a database reset between
 * runs (rehearsals), their stock would eventually run out and purchases fail
 * with 409; a product below half its sample stock is put back to it. Returns
 * how many were restocked.
 */
export function restockSamples(): number {
  let restocked = 0;
  for (const [id, stock] of Object.entries(SAMPLE_STOCK)) {
    if (inventory(id) < stock / 2) {
      setInventory(id, stock);
      restocked++;
    }
  }
  return restocked;
}
