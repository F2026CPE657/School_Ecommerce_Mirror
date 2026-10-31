import { randomUUID } from 'node:crypto';

import express, { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError, REQUEST_ID_HEADER, SERVICE_TOKEN_HEADER, ServiceCallError } from '@ecommerce/shared';
import type { ServiceClient } from '@ecommerce/shared';

/** A public path prefix and the service that serves everything under it. */
export interface Route {
  prefix: string;
  service: string;
}

/**
 * The public API: every external interface in the ICDs, by the service that
 * owns it. /internal/* is deliberately absent; every ICD says service-to-
 * service routes are not routed by the API Gateway, so they answer 404 here.
 */
export const ROUTES: readonly Route[] = [
  { prefix: '/auth', service: 'auth' },
  { prefix: '/products', service: 'product-search' },
  { prefix: '/cart', service: 'cart' },
  { prefix: '/checkout', service: 'checkout' },
  { prefix: '/orders', service: 'checkout' },
];

/** The largest request body the gateway forwards. */
export const BODY_LIMIT = '1mb';

/**
 * Connection-level headers, which describe one hop and must not be forwarded
 * (RFC 9110 §7.6.1), plus the ones fetch or Express set for themselves.
 */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
]);

/**
 * Request headers a client must never set. Only services may send a service
 * token, and the gateway, as the edge, is the only source of forwarding
 * headers (the Auth Service trusts X-Forwarded-For from private addresses for
 * its per-IP login lockout).
 */
const CLIENT_FORBIDDEN = new Set([
  SERVICE_TOKEN_HEADER.toLowerCase(),
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
]);

/**
 * Forwards each route's requests to its service through `clients` (one per
 * service, keyed by name) and relays the answer as it came, status, headers,
 * and body. When a service gives no answer, the client gets an ICD-style
 * error instead: 502 DEPENDENCY_UNAVAILABLE if it couldn't be reached, 504
 * GATEWAY_TIMEOUT if it was too slow, and 503 SERVICE_UNAVAILABLE with
 * Retry-After while its circuit breaker is open.
 */
export function createProxyRouter(clients: ReadonlyMap<string, ServiceClient>, routes: readonly Route[] = ROUTES): Router {
  const router = Router();
  // Bodies are forwarded as raw bytes, whatever their type.
  const rawBody = express.raw({ type: () => true, limit: BODY_LIMIT });

  for (const { prefix, service } of routes) {
    const client = clients.get(service);
    if (!client) throw new Error(`gateway: no client for service "${service}" (route ${prefix})`);
    router.use(prefix, rawBody, (req: Request, res: Response) => forward(client, req, res));
  }

  return router;
}

async function forward(client: ServiceClient, req: Request, res: Response): Promise<void> {
  const requestId = req.get(REQUEST_ID_HEADER) || randomUUID();
  res.set(REQUEST_ID_HEADER, requestId);

  // Stop waiting on the service if the client hangs up.
  const clientGone = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) clientGone.abort();
  });

  let upstream: globalThis.Response;
  try {
    upstream = await client.request(req.originalUrl, {
      method: req.method,
      headers: forwardedHeaders(req),
      body: Buffer.isBuffer(req.body) && req.body.length > 0 ? req.body : undefined,
      requestId,
      signal: clientGone.signal,
    });
  } catch (err) {
    if (clientGone.signal.aborted) return;
    if (err instanceof ServiceCallError) throw unavailable(err, client, res);
    throw err;
  }

  res.status(upstream.status);
  upstream.headers.forEach((value, name) => {
    // fetch has already decoded the body, so its encoding no longer applies.
    if (HOP_BY_HOP.has(name) || name === 'content-encoding' || name === 'set-cookie') return;
    res.set(name, value);
  });
  for (const cookie of upstream.headers.getSetCookie()) res.append('Set-Cookie', cookie);
  res.end(Buffer.from(await upstream.arrayBuffer()));
}

/** The client's headers, minus hop-by-hop and forbidden ones, plus X-Forwarded-*. */
function forwardedHeaders(req: Request): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || HOP_BY_HOP.has(name) || CLIENT_FORBIDDEN.has(name)) continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v);
  }
  if (req.socket.remoteAddress) headers.set('X-Forwarded-For', req.socket.remoteAddress);
  headers.set('X-Forwarded-Proto', req.protocol);
  const host = req.get('host');
  if (host) headers.set('X-Forwarded-Host', host);
  return headers;
}

function unavailable(err: ServiceCallError, client: ServiceClient, res: Response): ApiError {
  console.error(`gateway: ${err.message}`);
  const details = { service: err.service };
  switch (err.reason) {
    case 'timeout':
      return new ApiError(504, 'GATEWAY_TIMEOUT', `The ${err.service} service did not answer in time`, details);
    case 'circuit-open':
      res.set('Retry-After', String(Math.max(1, Math.ceil(client.breaker.retryAfterMs / 1000))));
      return new ApiError(503, 'SERVICE_UNAVAILABLE', `The ${err.service} service is temporarily unavailable`, details);
    case 'unreachable':
      return new ApiError(502, 'DEPENDENCY_UNAVAILABLE', `The ${err.service} service is unavailable`, details);
  }
}
