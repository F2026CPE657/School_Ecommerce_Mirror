import type { NextFunction, Request, Response } from 'express';

import { ApiError } from '@ecommerce/shared';

import type { Service } from './services.ts';

// Request routing from the public entry point to the four domain services and
// the storefront (SDD §4.5.1, §5.2; STP TC-INT-008). No SRS functional
// requirement (the single public entry point of SRS §3.1.1). The API lives
// under /api only; the prefix is removed before forwarding, so the services
// keep their own paths (/api/cart -> cart's /cart). Every other GET or HEAD
// goes to the web service, which serves the storefront's pages. Internal
// routes (/internal/*, /api/internal/*) are never forwarded to anyone.

/** Where the API lives on the gateway. Each route below is under it. */
export const API_PREFIX = '/api';

/** The service (by name, see servicesFromEnv) that serves the storefront's pages. */
export const WEB_SERVICE = 'web';

/** Public API path prefixes (under API_PREFIX) and the service that serves each. */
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
 * Resolves the request target (req.originalUrl) to a downstream API service,
 * or undefined when it isn't a public API route. Only paths under API_PREFIX
 * are API routes; the prefix is dropped from the target ("/api/cart/items" ->
 * "/cart/items"). The path is normalized first, the way the URL that is
 * fetched would be ("/api/auth/../internal/x" becomes "/api/internal/x"), so
 * dot segments can't smuggle a request onto an unrouted path. Prefix matching
 * is exact and case-sensitive: "/api/auth" and "/api/auth/..." match,
 * "/api/authx", "/API/auth", and a bare "/auth" do not.
 */
export function resolveRoute(originalUrl: string, services: readonly Service[]): ResolvedRoute | undefined {
  const url = normalize(originalUrl);
  if (!url || !isUnder(url.pathname, API_PREFIX)) return undefined;
  const path = url.pathname.slice(API_PREFIX.length);
  const route = ROUTES.find((r) => isUnder(path, r.prefix));
  if (!route) return undefined;
  const service = services.find((s) => s.name === route.service);
  if (!service) return undefined;
  return { service, target: `${path}${url.search}` };
}

/**
 * Resolves a request for one of the storefront's pages or files to the web
 * service (WEB_SERVICE), or undefined: when there is no web service, when the
 * path is under API_PREFIX (the API's, routed or not), when it is an
 * internal path (/internal/*), which nothing public may reach, or when it
 * has an empty segment ("//"). The caller
 * only sends GET and HEAD requests here. The target is the normalized path
 * and query, unchanged otherwise.
 */
export function resolveWebRoute(originalUrl: string, services: readonly Service[]): ResolvedRoute | undefined {
  const url = normalize(originalUrl);
  // No file has an empty path segment; "//internal/x" or an absolute-form
  // target ("http://cart:3000/...") is never a page.
  if (!url || url.pathname.includes('//')) return undefined;
  if (isUnder(url.pathname, API_PREFIX) || isUnder(url.pathname, '/internal')) return undefined;
  const service = services.find((s) => s.name === WEB_SERVICE);
  if (!service) return undefined;
  return { service, target: `${url.pathname}${url.search}` };
}

/** `path` is `prefix` itself or below it ("/api", "/api/x"; not "/apix"). */
function isUnder(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** The request target as a URL with dot segments resolved, or undefined if it isn't a plain path. */
function normalize(originalUrl: string): URL | undefined {
  let url: URL;
  try {
    // A fixed origin, concatenated rather than used as a base, so a target
    // like "//host/x" stays a path instead of becoming another host.
    url = new URL(`http://gateway.invalid${originalUrl.startsWith('/') ? '' : '/'}${originalUrl}`);
  } catch {
    return undefined;
  }
  return url.host === 'gateway.invalid' ? url : undefined;
}

/** The X-Forwarded-For value to send: the incoming one with the client's IP appended. */
export function forwardedFor(incoming: string | string[] | undefined, clientIp: string | undefined): string | undefined {
  const prior = (Array.isArray(incoming) ? incoming.join(', ') : incoming)?.trim();
  if (!clientIp) return prior || undefined;
  return prior ? `${prior}, ${clientIp}` : clientIp;
}

/**
 * Middleware forwarding a resolved request (res.locals.route, set by the
 * routing step) to its service (an API service or the web service) with `fetchFn`, then relaying the status, body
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
