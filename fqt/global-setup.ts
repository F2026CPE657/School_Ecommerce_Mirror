import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { removeTestProducts } from './lib/catalog.ts';
import { cleanUpAfterStoppedRun, restockSamples } from './lib/cleanup.ts';
import { GATEWAY_URL, KUBE_CONTEXT, resultsDir } from './lib/config.ts';
import { closeForwards } from './lib/kube.ts';
import { applyRunSettings, restoreDefaults, statementLogging } from './lib/settings.ts';

// Runs once before and after the whole run: puts back anything a stopped
// earlier run left behind, checks the kind deployment is up, records what is
// being tested, applies the run-wide settings (fqt/README.md, "Settings the
// run changes"), and puts the defaults back at the end. FQT_KEEP_SETTINGS=1
// leaves the run-wide settings on, e.g. while rehearsing, so the next run
// starts fast.

export default async function setup(): Promise<() => Promise<void>> {
  try {
    execFileSync('kubectl', ['config', 'get-contexts', KUBE_CONTEXT], { stdio: 'ignore' });
  } catch {
    throw new Error(`No kubectl context "${KUBE_CONTEXT}". Deploy the system first: bash k8s/up.sh`);
  }
  for (const fix of cleanUpAfterStoppedRun()) console.log(`Before the run: ${fix}.`);
  const restocked = restockSamples();
  if (restocked > 0) console.log(`Before the run: restocked ${restocked} sample product(s) earlier runs had bought down.`);
  let health: { status?: string } = {};
  try {
    health = (await (await fetch(`${GATEWAY_URL}/health/services`, { signal: AbortSignal.timeout(5_000) })).json()) as typeof health;
  } catch {
    throw new Error(`Can't reach the Gateway at ${GATEWAY_URL}. Deploy the system first: bash k8s/up.sh`);
  }
  if (health.status !== 'ok') {
    throw new Error(`The Gateway reports a service down: ${JSON.stringify(health)}. Check: bash k8s/status.sh`);
  }

  writeFileSync(
    join(resultsDir(), 'run.json'),
    JSON.stringify({ runId: process.env.FQT_RUN_ID, startedAt: new Date().toISOString(), gateway: GATEWAY_URL, commit: commit() }, null, 2),
  );
  applyRunSettings();

  return async () => {
    closeForwards();
    // The storefront shows only the real catalog again (always, even when the
    // settings are kept on).
    const removed = removeTestProducts();
    if (removed > 0) console.log(`Removed the ${removed} test products this run created; the storefront shows only the real catalog.`);
    if (process.env.FQT_KEEP_SETTINGS) return;
    statementLogging(false);
    restoreDefaults();
  };
}

function commit(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}
