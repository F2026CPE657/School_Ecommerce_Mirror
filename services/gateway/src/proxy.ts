import type { NextFunction, Request, Response } from 'express';

import { ApiError } from '@ecommerce/shared';

import type { Service } from './services.ts';

// Request routing from the public entry point to the four domain services
// (SDD §4.5.1, §5.2; STP TC-INT-008). No SRS functional requirement (the
// single public entry point of SRS §3.1.1). Internal routes (/internal/*) are
// never in the routing table, so they are never forwarded.

/** Public path prefixes and the service (by name, see servicesFromEnv) that serves each. */
export const ROUTES: readonly { prefix: string; service: string }[] = [
  { prefix: '/auth', service: 'auth' },
  { prefix: '/products', service: 'product-search' },
  { prefix: '/categories', service: 'product-search' },
  { prefix: '/cart', service: 'cart' },
  { prefix: '/checkout', service: 'checkout' },
  { prefix: '/orders', service: 'checkout' },
];

/** Request headers copied to the downstream service (besides X-Forwarded-For). */
export const FORWARDED_REQUEST_HEADERS = [
  'authorization',
  'x-cart-session-token',
  'idempotency-key',
  'content-type',
] as const;

/** Response headers copied back to the client. */
export const PASSED_BACK_RESPONSE_HEADERS = [
  'content-type',
  'location',
  'x-cart-session-token',
  'idempotent-replayed',
  'server-timing',
] as const;

/** How long to wait for a downstream service before giving up (502). */
export const PROXY_TIMEOUT_MS = 30_000;

/** Methods whose request body is forwarded. */
const METHODS_WITHOUT_BODY = new Set(['GET', 'HEAD']);

/** Statuses that never carry a body. */
const STATUSES_WITHOUT_BODY = new Set([204, 205, 304]);

/** A matched route: the downstream service and the path + query to request there. */
export interface ResolvedRoute {
  service: Service;
  /** Normalized path and query string, e.g. "/products?query=milk". */
  target: string;
}

/**
 * Resolves the request target (req.originalUrl) to a downstream service, or
 * undefined when it isn't a public route. The path is normalized first, the
 * way the URL that is fetched would be ("/auth/../internal/x" becomes
 * "/internal/x"), so dot segments can't smuggle a request onto an unrouted
 * path. Prefix matching is exact and case-sensitive: "/auth" and "/auth/..."
 * match, "/authx" and "/AUTH" do not.
 */
export function resolveRoute(originalUrl: string, services: readonly Service[]): ResolvedRoute | undefined {
  let url: URL;
  try {
    // A fixed origin, concatenated rather than used as a base, so a target
    // like "//host/x" stays a path instead of becoming another host.
    url = new URL(`http://gateway.invalid${originalUrl.startsWith('/') ? '' : '/'}${originalUrl}`);
  } catch {
    return undefined;
  }
  if (url.host !== 'gateway.invalid') return undefined;
  const path = url.pathname;
  const route = ROUTES.find((r) => path === r.prefix || path.startsWith(`${r.prefix}/`));
  if (!route) return undefined;
  const service = services.find((s) => s.name === route.service);
  if (!service) return undefined;
  return { service, target: `${path}${url.search}` };
}

/** The X-Forwarded-For value to send: the incoming one with the client's IP appended. */
export function forwardedFor(incoming: string | string[] | undefined, clientIp: string | undefined): string | undefined {
  const prior = (Array.isArray(incoming) ? incoming.join(', ') : incoming)?.trim();
  if (!clientIp) return prior || undefined;
  return prior ? `${prior}, ${clientIp}` : clientIp;
}

/**
 * Middleware forwarding a resolved request (res.locals.route, set by the
 * routing step) to its service with `fetchFn`, then relaying the status, body
 * and PASSED_BACK_RESPONSE_HEADERS. A service that can't be reached (refused,
 * DNS failure, reset, PROXY_TIMEOUT_MS elapsed) answers 502
 * DEPENDENCY_UNAVAILABLE.
 */
export function proxy(fetchFn: typeof fetch, timeoutMs = PROXY_TIMEOUT_MS) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const { service, target } = res.locals.route as ResolvedRoute;

    const headers = new Headers();
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = req.headers[name];
      if (typeof value === 'string') headers.set(name, value);
    }
    const xff = forwardedFor(req.headers['x-forwarded-for'], req.socket.remoteAddress);
    if (xff) headers.set('x-forwarded-for', xff);

    const body =
      !METHODS_WITHOUT_BODY.has(req.method) && Buffer.isBuffer(req.body) && req.body.length > 0
        ? (req.body as Buffer)
        : undefined;

    let upstream: globalThis.Response;
    let payload: Buffer;
    try {
      upstream = await fetchFn(`${service.url}${target}`, {
        method: req.method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      payload = Buffer.from(await upstream.arrayBuffer());
    } catch (err) {
      console.error(`gateway: ${service.name} unreachable for ${req.method} ${target}:`, describe(err));
      next(new ApiError('DEPENDENCY_UNAVAILABLE', 'A required service is temporarily unavailable.'));
      return;
    }

    res.status(upstream.status);
    for (const name of PASSED_BACK_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value !== null) res.setHeader(name, value);
    }
    if (STATUSES_WITHOUT_BODY.has(upstream.status) || req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(payload);
  };
}

function describe(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'TimeoutError') return 'timed out';
    const code = (err.cause as { code?: unknown } | undefined)?.code;
    return typeof code === 'string' ? code : err.message;
  }
  return String(err);
}
