import { DEFAULT_SETTINGS, RUN_SETTINGS } from './config.ts';
import { psql, setEnv } from './kube.ts';

// The run-wide settings and statement logging (fqt/README.md, "Settings the run
// changes").

/** Auth logs one-time tokens; the Gateway doesn't throttle the driver. Restarts only what changes. */
export function applyRunSettings(): void {
  setEnv('auth', RUN_SETTINGS.auth);
  setEnv('gateway', RUN_SETTINGS.gateway);
}

/** Back to the deployed defaults (before portion G, and at the end of the run). */
export function restoreDefaults(): void {
  setEnv('auth', DEFAULT_SETTINGS.auth);
  setEnv('gateway', DEFAULT_SETTINGS.gateway);
}

/**
 * Turns the database's statement log on or off (log_statement = 'all'), so
 * gateway calls can be lined up with transactions (E-19, F-20, G-35 to G-41).
 */
export function statementLogging(on: boolean): void {
  psql(on ? "ALTER SYSTEM SET log_statement = 'all';" : 'ALTER SYSTEM RESET log_statement;');
  psql('SELECT pg_reload_conf();');
}
