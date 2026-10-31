import { SERVICE_TOKEN_HEADER, signServiceToken } from './auth.ts';

/** Correlates one client request across every service it touches. */
export const REQUEST_ID_HEADER = 'X-Request-Id';

/** Why a call got no answer from the service. */
export type ServiceCallFailure = 'unreachable' | 'timeout' | 'circuit-open';

/**
 * A call to another service that got no HTTP answer: the service couldn't be
 * reached, didn't answer in time, or its circuit breaker is open. Any HTTP
 * answer, error statuses included, comes back as a Response instead; what a
 * 4xx or 5xx means is the caller's business.
 */
export class ServiceCallError extends Error {
  readonly service: string;
  readonly reason: ServiceCallFailure;

  constructor(service: string, reason: ServiceCallFailure, cause?: unknown) {
    const detail = cause === undefined ? '' : ` (${describeFetchError(cause)})`;
    super(`${service}: ${reason}${detail}`, { cause });
    this.name = 'ServiceCallError';
    this.service = service;
    this.reason = reason;
  }
}

export type CircuitState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerOptions {
  /** Consecutive failed calls that open the circuit. Default 5. */
  failureThreshold?: number;
  /** How long the circuit stays open before letting a trial call through. Default 30 s. */
  openForMs?: number;
  now?: () => number;
}

/**
 * Stops calling a service that keeps failing, so callers fail fast instead
 * of each waiting out a timeout. Closed: calls go through. After
 * `failureThreshold` consecutive failures it opens, and calls are refused for
 * `openForMs`. Then it is half-open: one trial call goes through, and its
 * outcome closes the circuit or opens it again.
 */
export class CircuitBreaker {
  readonly #failureThreshold: number;
  readonly #openForMs: number;
  readonly #now: () => number;
  #failures = 0;
  /** When an open circuit turns half-open; undefined while closed. */
  #openUntil: number | undefined;
  #trialInFlight = false;

  constructor({ failureThreshold = 5, openForMs = 30_000, now = Date.now }: CircuitBreakerOptions = {}) {
    this.#failureThreshold = failureThreshold;
    this.#openForMs = openForMs;
    this.#now = now;
  }

  get state(): CircuitState {
    if (this.#openUntil === undefined) return 'closed';
    return this.#now() < this.#openUntil ? 'open' : 'half-open';
  }

  /** Milliseconds until an open circuit lets a trial call through; 0 otherwise. */
  get retryAfterMs(): number {
    return this.state === 'open' ? (this.#openUntil as number) - this.#now() : 0;
  }

  /**
   * Whether a call may go ahead now. A caller that gets true must report the
   * outcome with succeeded(), failed(), or abandoned().
   */
  tryAcquire(): boolean {
    const state = this.state;
    if (state === 'closed') return true;
    if (state === 'open' || this.#trialInFlight) return false;
    this.#trialInFlight = true;
    return true;
  }

  succeeded(): void {
    this.#failures = 0;
    this.#openUntil = undefined;
    this.#trialInFlight = false;
  }

  failed(): void {
    this.#trialInFlight = false;
    this.#failures += 1;
    // A failed trial call reopens the circuit straight away.
    if (this.#openUntil !== undefined || this.#failures >= this.#failureThreshold) {
      this.#openUntil = this.#now() + this.#openForMs;
    }
  }

  /** The call was cancelled by its caller, so it says nothing about the service. */
  abandoned(): void {
    this.#trialInFlight = false;
  }
}

export interface ServiceClientOptions {
  /** The service being called, for errors and logs, e.g. "product-search". */
  service: string;
  /** Its base URL, no trailing slash, e.g. http://product-search:3000. */
  baseUrl: string;
  /**
   * This service's identity. With a secret, every request carries a fresh
   * service token naming `name` in X-Service-Token.
   */
  caller?: { name: string; secret: string | undefined };
  /** Per attempt. Default 2 s. */
  timeoutMs?: number;
  /**
   * Further attempts for an idempotent request (GET, HEAD, OPTIONS) that
   * couldn't reach the service. Never for a timeout, which may mean the
   * service is slow rather than gone, or for any HTTP answer. Default 2.
   */
  retries?: number;
  /** Backoff before retry n (from 0) is retryDelayMs × 2ⁿ, plus up to 50% jitter. Default 100 ms. */
  retryDelayMs?: number;
  /** Default: a new CircuitBreaker with its defaults. */
  breaker?: CircuitBreaker;
  fetch?: typeof fetch;
}

export interface ServiceRequest {
  /** Default GET. */
  method?: string;
  headers?: ConstructorParameters<typeof Headers>[0];
  body?: string | Uint8Array;
  /** Sent as X-Request-Id. */
  requestId?: string;
  /** Aborts the call when the caller no longer wants the answer. */
  signal?: AbortSignal;
}

export interface ServiceClient {
  readonly service: string;
  readonly breaker: CircuitBreaker;
  /**
   * Sends `path` (with any query string) to the service and returns its
   * answer, whatever the status. Throws ServiceCallError if there is none;
   * if `signal` aborts, rejects with its reason.
   */
  request(path: string, request?: ServiceRequest): Promise<Response>;
}

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The integration layer's HTTP client for calling another service: a timeout
 * per attempt, retries with exponential backoff for idempotent requests that
 * didn't reach the service, a circuit breaker, and the calling service's
 * identity attached to every request.
 */
export function createServiceClient(options: ServiceClientOptions): ServiceClient {
  const {
    service,
    baseUrl,
    caller,
    timeoutMs = 2_000,
    retries = 2,
    retryDelayMs = 100,
    breaker = new CircuitBreaker(),
    fetch: fetchFn = fetch,
  } = options;

  async function request(path: string, req: ServiceRequest = {}): Promise<Response> {
    const method = (req.method ?? 'GET').toUpperCase();
    const attempts = IDEMPOTENT_METHODS.has(method) ? retries + 1 : 1;

    for (let attempt = 0; ; attempt++) {
      if (!breaker.tryAcquire()) throw new ServiceCallError(service, 'circuit-open');

      const headers = new Headers(req.headers);
      if (caller?.secret) headers.set(SERVICE_TOKEN_HEADER, signServiceToken(caller.secret, caller.name));
      if (req.requestId) headers.set(REQUEST_ID_HEADER, req.requestId);
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = req.signal ? AbortSignal.any([timeout, req.signal]) : timeout;

      try {
        const res = await fetchFn(`${baseUrl}${path}`, { method, headers, body: req.body, signal });
        breaker.succeeded();
        return res;
      } catch (err) {
        if (req.signal?.aborted) {
          breaker.abandoned();
          throw req.signal.reason;
        }
        breaker.failed();
        const reason = timeout.aborted ? 'timeout' : 'unreachable';
        if (reason === 'timeout' || attempt + 1 >= attempts) throw new ServiceCallError(service, reason, err);
        await sleep(retryDelayMs * 2 ** attempt * (1 + Math.random() / 2));
      }
    }
  }

  return { service, breaker, request };
}

/** Turns fetch's rejections into something short and readable, e.g. "ECONNREFUSED". */
export function describeFetchError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'TimeoutError') return 'timed out';
    // Node's fetch rejects with "fetch failed" and puts the real reason
    // (ECONNREFUSED, ENOTFOUND, ...) on `cause`.
    const code = (err.cause as { code?: unknown } | undefined)?.code;
    return typeof code === 'string' ? code : err.message;
  }
  return String(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
