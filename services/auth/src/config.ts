import { generateKeyPairSync } from 'node:crypto';

import { requireEnv, unescapePem } from '@ecommerce/shared';

// Auth Service configuration, read once from the environment at startup
// (SRS v1.2 §3.5, docs/srs.md; Auth Service ICD v1.2 §4.3, §7.4,
// docs/icd/auth-service.md).
// FR-1.10, FR-1.11: separately configurable access/refresh token lifetimes.
// FR-1.14: lockout threshold and cool-down.

export interface AuthConfig {
  /** PEM-encoded RSA private key. Only the Auth Service ever holds this. */
  privateKey: string;
  /** PEM-encoded RSA public key; the same value other services get as JWT_PUBLIC_KEY. */
  publicKey: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  emailVerificationTtlSeconds: number;
  passwordResetTtlSeconds: number;
  /** Consecutive login failures, per account or per source IP, before locking (Auth ICD §7.4). */
  maxLoginFailures: number;
  lockoutSeconds: number;
  /** bcrypt cost factor. Tests lower it; each +1 doubles the hashing time. */
  bcryptRounds: number;
  /**
   * Express "trust proxy" setting, so req.ip is the client's IP behind the
   * gateway. TRUST_PROXY; default false (X-Forwarded-For is ignored).
   */
  trustProxy: boolean | string;
  /** INTERNAL_API_KEY: the X-Internal-Key that AUTH-INT-01 callers must send (SDD §4.5.2). */
  internalApiKey: string;
}

/**
 * Reads the config from the environment. JWT_PRIVATE_KEY, JWT_PUBLIC_KEY, and
 * INTERNAL_API_KEY are required: the service refuses to start without them.
 * Only with ALLOW_EPHEMERAL_KEYS=true (tests and local experiments) does a
 * missing key pair fall back to a throwaway one, which works for this process
 * only -- tokens won't survive a restart, and no other service can verify
 * them. Every other setting has a default.
 */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  let { privateKey, publicKey } = keysFromEnv(env);
  if (!privateKey || !publicKey) {
    if (env.ALLOW_EPHEMERAL_KEYS !== 'true') {
      throw new Error('auth: JWT_PRIVATE_KEY and JWT_PUBLIC_KEY must be set (npm run keys:generate makes a development pair)');
    }
    console.warn(
      'auth: JWT_PRIVATE_KEY/JWT_PUBLIC_KEY not set and ALLOW_EPHEMERAL_KEYS=true; using a throwaway key pair. ' +
        'Tokens will not survive a restart and other services cannot verify them.',
    );
    ({ privateKey, publicKey } = throwawayKeyPair());
  }

  // FR-1.10, FR-1.11: access and refresh lifetimes, configured separately; the
  // refresh token must outlive the access token, so the service refuses to
  // start otherwise.
  const accessTokenTtlSeconds = positiveInt(env, 'ACCESS_TOKEN_TTL_SECONDS', 900);
  const refreshTokenTtlSeconds = positiveInt(env, 'REFRESH_TOKEN_TTL_SECONDS', 604_800);
  if (refreshTokenTtlSeconds <= accessTokenTtlSeconds) {
    throw new Error(
      `REFRESH_TOKEN_TTL_SECONDS (${refreshTokenTtlSeconds}) must be greater than ACCESS_TOKEN_TTL_SECONDS (${accessTokenTtlSeconds})`,
    );
  }

  return {
    privateKey,
    publicKey,
    internalApiKey: requireEnv('INTERNAL_API_KEY', env),
    accessTokenTtlSeconds,
    refreshTokenTtlSeconds,
    emailVerificationTtlSeconds: positiveInt(env, 'EMAIL_VERIFICATION_TTL_SECONDS', 86_400),
    passwordResetTtlSeconds: positiveInt(env, 'PASSWORD_RESET_TTL_SECONDS', 3_600),
    // FR-1.14: lock after three failures, for a configurable cool-down.
    maxLoginFailures: positiveInt(env, 'MAX_LOGIN_FAILURES', 3),
    lockoutSeconds: positiveInt(env, 'LOCKOUT_SECONDS', 900),
    bcryptRounds: positiveInt(env, 'BCRYPT_ROUNDS', 12),
    trustProxy: trustProxyFromEnv(env.TRUST_PROXY),
  };
}

/**
 * TRUST_PROXY: unset, empty, or "false" trusts no proxy (so a client can't
 * spoof its source IP for the FR-1.14 per-IP lockout with X-Forwarded-For);
 * "true" trusts every hop; anything else is passed to Express as is (e.g.
 * "uniquelocal" behind the API Gateway on the private container network).
 */
function trustProxyFromEnv(raw: string | undefined): boolean | string {
  if (raw === undefined || raw.trim() === '' || raw.trim() === 'false') return false;
  if (raw.trim() === 'true') return true;
  return raw.trim();
}

function keysFromEnv(env: NodeJS.ProcessEnv): { privateKey?: string; publicKey?: string } {
  // .env files and compose `environment:` entries can't easily hold multi-line
  // values, so accept PEMs with literal "\n" escapes too.
  const unescape = (pem: string | undefined) => (pem?.trim() ? unescapePem(pem) : undefined);
  return { privateKey: unescape(env.JWT_PRIVATE_KEY), publicKey: unescape(env.JWT_PUBLIC_KEY) };
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer, got "${raw}"`);
  return value;
}

// Generating an RSA key takes a noticeable moment, so do it at most once.
let throwawayKeys: { privateKey: string; publicKey: string } | undefined;
function throwawayKeyPair(): { privateKey: string; publicKey: string } {
  return (throwawayKeys ??= generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  }));
}
