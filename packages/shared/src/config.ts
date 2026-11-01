// Helpers for reading required settings from the environment. Every secret
// (database password, JWT keys, INTERNAL_API_KEY) comes from the environment
// with no built-in fallback, and a service refuses to start without one (SDD
// v1.2 §2.3). No SRS functional requirement (configuration via environment
// variables, SRS v1.2 §3.5, docs/srs.md).

/** The value of `name`; throws (stopping the service at startup) if it's unset or empty. */
export function requireEnv(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`${name} is not set; see the service README for the required environment variables`);
  }
  return value;
}

/**
 * A PEM key from `name`. .env files and compose `environment:` entries can't
 * easily hold multi-line values, so literal "\n" escapes are turned back into
 * newlines.
 */
export function requirePemEnv(name: string, env: NodeJS.ProcessEnv = process.env): string {
  return unescapePem(requireEnv(name, env));
}

/** Turns literal "\n" escapes in a PEM back into newlines. */
export function unescapePem(pem: string): string {
  return pem.replace(/\\n/g, '\n');
}
