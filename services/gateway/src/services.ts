// The downstream services the gateway fronts, and their health checks. No SRS
// functional requirement (availability monitoring, SRS §3.6.2,
// docs/srs.md).

/** A downstream service the gateway talks to. */
export interface Service {
  name: string;
  /** Base URL, no trailing slash, e.g. http://auth:3000 */
  url: string;
}

/**
 * Where each service lives, from AUTH_URL, PRODUCT_SEARCH_URL, CART_URL,
 * CHECKOUT_URL, and WEB_URL (the storefront's pages). The defaults are each
 * service's dev-container port (see services/<name>/src/server.ts); the
 * integration deployment sets them to http://<name>:3000 (see
 * .devcontainer/docker-compose.yml).
 */
export function servicesFromEnv(env: NodeJS.ProcessEnv = process.env): Service[] {
  return [
    { name: 'auth', url: env.AUTH_URL ?? 'http://localhost:3001' },
    { name: 'product-search', url: env.PRODUCT_SEARCH_URL ?? 'http://localhost:3002' },
    { name: 'cart', url: env.CART_URL ?? 'http://localhost:3003' },
    { name: 'checkout', url: env.CHECKOUT_URL ?? 'http://localhost:3004' },
    { name: 'web', url: env.WEB_URL ?? 'http://localhost:3005' },
  ];
}

/** How long to wait for a service before reporting it as timed out. */
export const SERVICE_TIMEOUT_MS = 2_000;

export interface ServiceHealth {
  service: string;
  /** GET /health answered 2xx: the process is up. */
  live: boolean;
  /** GET /ready answered 2xx: it can reach its dependencies (the database). */
  ready: boolean;
  /** Wall-clock time for both checks, which run in parallel. */
  latencyMs: number;
  /** Why it isn't live/ready, e.g. "/ready: HTTP 503". Absent when healthy. */
  error?: string;
}

/**
 * Checks `service`'s /health and /ready in parallel. Never throws: an
 * unreachable, slow, or failing service comes back as not live/ready with
 * the reason.
 */
export async function checkHealth(service: Service, fetchFn: typeof fetch): Promise<ServiceHealth> {
  const start = Date.now();
  const [health, ready] = await Promise.all([
    get(`${service.url}/health`, fetchFn),
    get(`${service.url}/ready`, fetchFn),
  ]);
  const latencyMs = Date.now() - start;

  const result: ServiceHealth = { service: service.name, live: health.ok, ready: ready.ok, latencyMs };
  // If /health failed, /ready almost certainly failed the same way; report the
  // more fundamental one.
  if (!health.ok) result.error = `/health: ${health.error}`;
  else if (!ready.ok) result.error = `/ready: ${ready.error}`;
  return result;
}

type GetResult = { ok: true } | { ok: false; error: string };

/** GET `url` with a timeout; 2xx is ok, anything else is an error. */
async function get(url: string, fetchFn: typeof fetch): Promise<GetResult> {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(SERVICE_TIMEOUT_MS) });
    // Read the body so the connection is released back to the pool.
    await res.text();
    return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, error: describeFetchError(err) };
  }
}

/** Turns fetch's rejections into something short and readable. */
function describeFetchError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'TimeoutError') return 'timed out';
    // Node's fetch rejects with "fetch failed" and puts the real reason
    // (ECONNREFUSED, ENOTFOUND, ...) on `cause`.
    const code = (err.cause as { code?: unknown } | undefined)?.code;
    return typeof code === 'string' ? code : err.message;
  }
  return String(err);
}
