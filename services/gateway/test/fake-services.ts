import { vi } from 'vitest';

/**
 * How a fake service behaves:
 * - healthy: /health ok, /ready up
 * - not-ready: /health ok, /ready 503 (e.g. it can't reach the database)
 * - down: nothing listening (connection refused)
 * - hang: never answers; only rejects once the caller's timeout aborts it
 */
export type Behavior = 'healthy' | 'not-ready' | 'down' | 'hang';

/**
 * A `fetch` standing in for the downstream services, keyed by hostname (so
 * http://cart:3000/ready is "cart"). Services not listed are healthy.
 * `delayMs` makes every answer take that long. `inFlight()`/`maxInFlight()`
 * report concurrency, to check that calls run in parallel.
 */
export function fakeServices(behaviors: Record<string, Behavior> = {}, { delayMs = 0 } = {}) {
  let inFlight = 0;
  let maxInFlight = 0;

  const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const behavior = behaviors[url.hostname] ?? 'healthy';

    if (behavior === 'hang') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    }

    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (behavior === 'down') {
        // What Node's fetch actually rejects with when nothing is listening.
        throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
      }
      if (url.pathname === '/ready') {
        return behavior === 'not-ready' ? new Response('down', { status: 503 }) : new Response('up');
      }
      return new Response('ok');
    } finally {
      inFlight--;
    }
  });

  return Object.assign(fetchFn, { maxInFlight: () => maxInFlight });
}
