import { randomInt } from 'node:crypto';

import { expect } from 'vitest';

import { GATEWAY_URL } from './config.ts';
import type { ServiceName } from './config.ts';
import { record } from './evidence.ts';
import { internalKey, serviceUrl } from './kube.ts';

// HTTP for the FQT driver: client-facing calls through the Gateway (FQT plan
// Section 1.2), internal calls straight to a service, and the checks every step
// makes on status codes and the ICD error envelope. Every call is recorded as
// evidence.

export interface ApiResponse<T = any> {
  status: number;
  /** Parsed JSON, the raw text if it isn't JSON, or null when empty. */
  body: T;
  headers: Headers;
  /** Wall-clock time for the call, in ms. */
  ms: number;
}

/** Who is calling: a customer's access token and/or a guest cart session token. */
export interface Caller {
  accessToken?: string;
  cartToken?: string;
}

export interface CallOptions {
  body?: unknown;
  /** Bearer token; overrides the caller's. */
  as?: Caller | null;
  headers?: Record<string, string>;
  /**
   * The client IP Auth sees (X-Forwarded-For; fqt/README.md, "How Some Steps
   * Work"). By default each call gets its own random test address, so failed
   * logins from different steps never add up to a per-IP lockout. Pass a fixed
   * address to make them add up on purpose.
   */
  clientIp?: string;
  timeoutMs?: number;
}

/** A random address in 198.18.0.0/15 (reserved for testing; not a private range Auth would trust). */
export function randomTestIp(): string {
  return `198.${18 + randomInt(2)}.${randomInt(256)}.${1 + randomInt(254)}`;
}

/**
 * A client-facing call through the Gateway. The services' routes are under
 * /api (`api('GET', '/products')` calls /api/products); the Gateway's own
 * /health, /health/services, and /ready are at its root.
 */
export function api<T = any>(method: string, path: string, options: CallOptions = {}): Promise<ApiResponse<T>> {
  const routed = /^\/(health|ready)(\/|$|\?)/.test(path) ? path : `/api${path}`;
  return call<T>(GATEWAY_URL, method, routed, options);
}

/**
 * An internal call straight to a service (port-forwarded), with the
 * X-Internal-Key header unless `headers` sets its own.
 */
export async function internal<T = any>(
  service: ServiceName,
  method: string,
  path: string,
  options: CallOptions & { key?: string | null } = {},
): Promise<ApiResponse<T>> {
  const base = await serviceUrl(service);
  const key = options.key === undefined ? internalKey() : options.key;
  const headers = { ...(key === null ? {} : { 'X-Internal-Key': key }), ...options.headers };
  return call<T>(base, method, path, { ...options, headers });
}

/** A call straight to a service's public routes (port-forwarded), bypassing the Gateway. */
export async function direct<T = any>(service: ServiceName, method: string, path: string, options: CallOptions = {}) {
  return call<T>(await serviceUrl(service), method, path, options);
}

async function call<T>(base: string, method: string, path: string, options: CallOptions): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = { 'X-Forwarded-For': options.clientIp ?? randomTestIp() };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.as?.accessToken) headers.Authorization = `Bearer ${options.as.accessToken}`;
  if (options.as?.cartToken) headers['X-Cart-Session-Token'] = options.as.cartToken;
  Object.assign(headers, options.headers);

  const started = performance.now();
  const send = () =>
    fetch(`${base}${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
  let res: Response;
  try {
    res = await send();
  } catch (err) {
    // A kept-alive connection the server closed while a step waited (e.g. on a
    // restart) fails before the request is sent; send it once more.
    const code = (err as { cause?: { code?: string } }).cause?.code;
    if (code !== 'UND_ERR_SOCKET' && code !== 'ECONNRESET') throw err;
    res = await send();
  }
  const text = await res.text();
  const ms = Math.round(performance.now() - started);
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  record('http', {
    request: { method, url: `${base}${path}`, body: redact(options.body) },
    response: { status: res.status, body, ms },
  });
  return { status: res.status, body: body as T, headers: res.headers, ms };
}

/** Passwords stay out of the evidence file (TC-SEC-002 searches for them). */
function redact(body: unknown): unknown {
  if (!body || typeof body !== 'object') return body;
  const copy: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  for (const key of ['password', 'newPassword']) if (key in copy) copy[key] = '[redacted]';
  return copy;
}

/** Asserts the status; on a mismatch the message shows the response body. */
export function expectStatus(res: ApiResponse, status: number): void {
  expect(res.status, `expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`).toBe(status);
}

/** Asserts an ICD error envelope with this status and code (SDD §5.4). */
export function expectError(res: ApiResponse, status: number, code?: string): void {
  expectStatus(res, status);
  expect(res.body, 'error envelope').toMatchObject({ error: { code: expect.any(String), message: expect.any(String) } });
  if (code) expect(res.body.error.code).toBe(code);
}
