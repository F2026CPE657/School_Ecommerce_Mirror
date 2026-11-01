import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { TlsOptions } from '@ecommerce/shared';

// Gateway configuration from environment variables (SRS §3.5, STP
// TC-PORT-002): the TLS certificate (SRS §3.1.4, SDD §4.5.1) and the per-IP
// rate limit (SDD §4.5.1). No SRS functional requirement.

/** Per-IP rate limit: at most `max` routed requests per `windowMs`. */
export interface RateLimitConfig {
  max: number;
  windowMs: number;
}

export const DEFAULT_RATE_LIMIT: RateLimitConfig = { max: 100, windowMs: 60_000 };

/** RATE_LIMIT_MAX (default 100) and RATE_LIMIT_WINDOW_MS (default 60000); positive integers. */
export function rateLimitFromEnv(env: NodeJS.ProcessEnv = process.env): RateLimitConfig {
  return {
    max: positiveInt(env, 'RATE_LIMIT_MAX', DEFAULT_RATE_LIMIT.max),
    windowMs: positiveInt(env, 'RATE_LIMIT_WINDOW_MS', DEFAULT_RATE_LIMIT.windowMs),
  };
}

/**
 * The certificate and key from TLS_CERT_PATH and TLS_KEY_PATH (PEM files;
 * relative paths resolve against the working directory). Both unset: plain
 * HTTP, for development only (undefined). Only one set, or a file that can't
 * be read: throws, so the gateway refuses to start rather than silently
 * serving plain HTTP.
 */
export function tlsFromEnv(env: NodeJS.ProcessEnv = process.env): TlsOptions | undefined {
  const certPath = env.TLS_CERT_PATH?.trim();
  const keyPath = env.TLS_KEY_PATH?.trim();
  if (!certPath && !keyPath) return undefined;
  if (!certPath || !keyPath) {
    throw new Error('Set both TLS_CERT_PATH and TLS_KEY_PATH (or neither, for plain HTTP in development)');
  }
  return { cert: readFileSync(resolve(certPath)), key: readFileSync(resolve(keyPath)) };
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer, got "${raw}"`);
  return value;
}
