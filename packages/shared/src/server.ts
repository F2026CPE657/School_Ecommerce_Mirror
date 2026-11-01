import http from 'node:http';
import https from 'node:https';

import type { Express } from 'express';

// Shared server startup and graceful shutdown. No SRS functional requirement
// (shared startup code, SRS §3.6.4, docs/srs.md); optional TLS termination
// per SRS §3.1.4 and SDD §4.5.1.

/** Lowest TLS version an https server accepts (SRS §3.1.4: TLS 1.2 or higher). */
export const TLS_MIN_VERSION = 'TLSv1.2';

/** PEM certificate (chain) and private key for an https server. */
export interface TlsOptions {
  cert: string | Buffer;
  key: string | Buffer;
}

export interface StartServerOptions {
  /** When given, serve https (TLS 1.2+) instead of plain http. */
  tls?: TlsOptions;
}

/** Anything that must be closed on shutdown, e.g. a pg Pool. */
export interface Closeable {
  end(): Promise<void>;
}

/**
 * An http server for `app`, or an https one accepting TLS 1.2 and above when
 * `tls` is given. Not yet listening.
 */
export function createServer(app: Express, tls?: TlsOptions): http.Server {
  if (!tls) return http.createServer(app);
  return https.createServer({ cert: tls.cert, key: tls.key, minVersion: TLS_MIN_VERSION }, app);
}

/**
 * Starts `app` on `port` (https when `options.tls` is set), and on
 * SIGINT/SIGTERM (Ctrl+C, `docker stop`, a Kubernetes pod shutting down)
 * stops accepting requests and closes the pool, if there is one, before
 * exiting.
 */
export function startServer(
  name: string,
  app: Express,
  pool: Closeable | null | undefined,
  port: number,
  options: StartServerOptions = {},
): void {
  const scheme = options.tls ? 'https' : 'http';
  const server = createServer(app, options.tls).listen(port, () => {
    console.log(`${name} listening on ${scheme}://localhost:${port}`);
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      server.close(() => {
        void (pool ? pool.end() : Promise.resolve()).then(() => process.exit(0));
      });
    });
  }
}
