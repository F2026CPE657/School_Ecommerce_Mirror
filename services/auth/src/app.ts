import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';

import bcrypt from 'bcryptjs';
import express, { Router } from 'express';
import type { Express, NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { JwtPayload } from 'jsonwebtoken';

import { createHealthRouter, notFoundHandler } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

// Implements docs/AuthService_openapi.yaml (the wire contract) and the Auth
// Service ICD v1.2, docs/icd/auth-service.md (schema, JWT scheme, policies).
// "Auth ICD" section and table references below are to that ICD.
//
// Implements SRS v1.2 (docs/srs.md) FR-1.1–FR-1.18 and FR-1.22: registration,
// email verification, login, tokens, lockout, profile, saved addresses,
// password reset, and logout; plus the internal saved-address lookup that
// Checkout uses for FR-4.4. FR-1.6 is partial (see the profile routes).
// FR-1.19–FR-1.21 (order history) belong to the Checkout/Order Service.

// --- Configuration ------------------------------------------------------------

/** Fixed `iss` claim on every token this service issues (Auth ICD Table 5-1). */
export const ISSUER = 'freshcart-auth-service';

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
  /** Express "trust proxy" setting, so req.ip is the client's IP behind the gateway. */
  trustProxy: string;
}

/**
 * Reads the config from the environment. Every setting except the key pair has
 * a default; without JWT_PRIVATE_KEY/JWT_PUBLIC_KEY a throwaway key pair is
 * generated, which works for this process only -- tokens won't survive a
 * restart, and no other service can verify them.
 */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  let { privateKey, publicKey } = keysFromEnv(env);
  if (!privateKey || !publicKey) {
    console.warn(
      'auth: JWT_PRIVATE_KEY/JWT_PUBLIC_KEY not set; using a throwaway key pair. ' +
        'Tokens will not survive a restart and other services cannot verify them.',
    );
    ({ privateKey, publicKey } = throwawayKeyPair());
  }

  return {
    privateKey,
    publicKey,
    // FR-1.10, FR-1.11: access and refresh lifetimes, configured separately
    // (partial: refresh > access holds for the defaults but isn't enforced).
    accessTokenTtlSeconds: positiveInt(env, 'ACCESS_TOKEN_TTL_SECONDS', 900),
    refreshTokenTtlSeconds: positiveInt(env, 'REFRESH_TOKEN_TTL_SECONDS', 604_800),
    emailVerificationTtlSeconds: positiveInt(env, 'EMAIL_VERIFICATION_TTL_SECONDS', 86_400),
    passwordResetTtlSeconds: positiveInt(env, 'PASSWORD_RESET_TTL_SECONDS', 3_600),
    // FR-1.14: lock after three failures, for a configurable cool-down.
    maxLoginFailures: positiveInt(env, 'MAX_LOGIN_FAILURES', 3),
    lockoutSeconds: positiveInt(env, 'LOCKOUT_SECONDS', 900),
    bcryptRounds: positiveInt(env, 'BCRYPT_ROUNDS', 12),
    // The gateway and every service sit on the private container network.
    trustProxy: env.TRUST_PROXY ?? 'loopback, linklocal, uniquelocal',
  };
}

function keysFromEnv(env: NodeJS.ProcessEnv): { privateKey?: string; publicKey?: string } {
  // .env files and compose `environment:` entries can't easily hold multi-line
  // values, so accept PEMs with literal "\n" escapes too.
  const unescape = (pem: string | undefined) => pem?.replace(/\\n/g, '\n');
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

// --- Notification Component (Auth ICD §4.4) -----------------------------------
// FR-1.5: email-verification message on registration.
// FR-1.17: password-reset link to the registered address.

export interface NotificationPayload {
  to: string;
  template: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET';
  data: { displayName: string; token: string; expiresAt: string };
}

/** Sends transactional email. Retrying failed deliveries is its job, not ours. */
export interface Notifier {
  send(payload: NotificationPayload): void | Promise<void>;
}

/**
 * TODO:
 * Stand-in until the real Notification Component exists: logs the email that
 * would be sent. Outside production it includes the token, so a developer can
 * complete verification and password resets by hand.
 */
export const consoleNotifier: Notifier = {
  send(payload) {
    const shown = process.env.NODE_ENV === 'production' ? { ...payload, data: { ...payload.data, token: '[redacted]' } } : payload;
    console.log('auth: notification:', JSON.stringify(shown));
  },
};

/** Fire-and-forget: a notifier failure is logged and never fails the request. */
function notify(notifier: Notifier, payload: NotificationPayload): void {
  const logFailure = (err: unknown) =>
    console.error(`auth: failed to hand ${payload.template} email to the notifier:`, err);
  try {
    Promise.resolve(notifier.send(payload)).catch(logFailure);
  } catch (err) {
    logFailure(err);
  }
}

// --- Errors (Auth ICD §6) -----------------------------------------------------

/** An error the client should see, rendered as the Auth ICD §6 error envelope. */
export class AuthError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// The status-taking variants also serve the single-use email tokens (FR-1.6,
// FR-1.18). (Auth ICD v1.2 Table 6-1 names those ONE_TIME_TOKEN_INVALID (400)
// and ONE_TIME_TOKEN_EXPIRED (410); this sends TOKEN_INVALID/TOKEN_EXPIRED.)
const unauthorized = () => new AuthError(401, 'UNAUTHORIZED', 'A valid bearer access token is required.');
const tokenInvalid = (status = 401) => new AuthError(status, 'TOKEN_INVALID', 'The token is invalid or has been revoked.');
const tokenExpired = (status = 401) => new AuthError(status, 'TOKEN_EXPIRED', 'The token has expired or has already been used.');
const forbidden = () => new AuthError(403, 'FORBIDDEN', 'You do not have access to this resource.');
const notFound = () => new AuthError(404, 'RESOURCE_NOT_FOUND', 'The requested resource does not exist.');
const invalidCredentials = () => new AuthError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
const accountLocked = () =>
  new AuthError(423, 'ACCOUNT_LOCKED', 'Too many failed login attempts. Try again later.');

/**
 * Renders every error as the Auth ICD §6 envelope. Anything that isn't an
 * AuthError is logged and reported as a bare INTERNAL_ERROR, so no stack traces
 * or database messages ever reach the client.
 */
function authErrorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  let error: AuthError;
  if (err instanceof AuthError) {
    error = err;
  } else if (isClientBodyError(err)) {
    // Malformed JSON, oversized body, etc., thrown by express.json().
    error = new AuthError(400, 'VALIDATION_ERROR', 'The request body could not be parsed as JSON.');
  } else {
    console.error('auth: unhandled error:', err);
    error = new AuthError(500, 'INTERNAL_ERROR', 'An unexpected error occurred.');
  }
  res.status(error.status).json({ error: { code: error.code, message: error.message, details: error.details } });
}

function isClientBodyError(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 500;
}

// --- Request validation -------------------------------------------------------

// FR-1.2: email address must be syntactically well-formed.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHONE_PATTERN = /^\+?[0-9][0-9 ()\-.]{2,31}$/;
const COUNTRY_PATTERN = /^[A-Za-z]{2}$/;
// bcrypt only looks at the first 72 bytes; reject longer passwords rather than
// silently ignoring the rest of them.
const MAX_PASSWORD_BYTES = 72;

interface StringRule {
  /** Default true. */
  required?: boolean;
  /** Allow JSON null (the field comes back as null). */
  nullable?: boolean;
  /** Default true: surrounding whitespace is removed before the length checks. */
  trim?: boolean;
  /** Default 1. */
  minLength?: number;
  maxLength: number;
  pattern?: RegExp;
  patternMessage?: string;
}

/**
 * Checks a JSON body field by field, collecting every problem so the client
 * gets them all at once in `details.fields`.
 */
class BodyValidator {
  readonly body: Record<string, unknown>;
  readonly errors: Record<string, string> = {};

  constructor(req: Request) {
    const body: unknown = req.body;
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new AuthError(400, 'VALIDATION_ERROR', 'The request body must be a JSON object.');
    }
    this.body = body as Record<string, unknown>;
  }

  has(field: string): boolean {
    return this.body[field] !== undefined;
  }

  string(field: string, rule: StringRule & { required: false; nullable: true }): string | null | undefined;
  string(field: string, rule: StringRule & { required: false }): string | undefined;
  string(field: string, rule: StringRule & { nullable: true }): string | null;
  string(field: string, rule: StringRule): string;
  string(field: string, rule: StringRule): string | null | undefined {
    const { required = true, nullable = false, trim = true, minLength = 1, maxLength } = rule;
    const raw = this.body[field];
    if (raw === undefined) {
      if (required) this.errors[field] = 'is required';
      return undefined;
    }
    if (raw === null) {
      if (!nullable) this.errors[field] = 'must not be null';
      return null;
    }
    if (typeof raw !== 'string') {
      this.errors[field] = 'must be a string';
      return undefined;
    }
    const value = trim ? raw.trim() : raw;
    if (value.length < minLength) this.errors[field] = minLength === 1 ? 'must not be empty' : `must be at least ${minLength} characters`;
    else if (value.length > maxLength) this.errors[field] = `must be at most ${maxLength} characters`;
    else if (rule.pattern && !rule.pattern.test(value)) this.errors[field] = rule.patternMessage ?? 'has an invalid format';
    return value;
  }

  email(field = 'email'): string {
    const value = this.string(field, { maxLength: 254, pattern: EMAIL_PATTERN, patternMessage: 'must be a valid email address' });
    return value?.toLowerCase();
  }

  optionalBoolean(field: string): boolean | undefined {
    const raw = this.body[field];
    if (raw === undefined) return undefined;
    if (typeof raw !== 'boolean') this.errors[field] = 'must be a boolean';
    return raw === true;
  }

  /** Records a problem found by a check outside this class. */
  fail(field: string, message: string): void {
    this.errors[field] ??= message;
  }

  /** Throws VALIDATION_ERROR if any field failed. */
  check(): void {
    if (Object.keys(this.errors).length > 0) {
      throw new AuthError(400, 'VALIDATION_ERROR', 'One or more fields are invalid.', { fields: this.errors });
    }
  }
}

// FR-1.4: password policy -- minimum length, mixed character types, and no
// email local part or display name.
/**
 * The Auth ICD Table 5-3 password complexity policy. Returns every rule the password breaks;
 * empty means it's acceptable.
 */
export function passwordPolicyViolations(password: string, email: string, displayName: string): string[] {
  const problems: string[] = [];
  if (password.length < 8) problems.push('must be at least 8 characters');
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) problems.push(`must be at most ${MAX_PASSWORD_BYTES} bytes`);
  if (!/[A-Z]/.test(password)) problems.push('must contain an uppercase letter');
  if (!/[a-z]/.test(password)) problems.push('must contain a lowercase letter');
  if (!/[0-9]/.test(password)) problems.push('must contain a numeral');
  if (!/[^A-Za-z0-9]/.test(password)) problems.push('must contain a symbol');

  const lower = password.toLowerCase();
  const localPart = email.split('@')[0]?.toLowerCase() ?? '';
  if (localPart && lower.includes(localPart)) problems.push('must not contain your email address');
  const name = displayName.trim().toLowerCase();
  if (name && lower.includes(name)) problems.push('must not contain your display name');
  return problems;
}

function checkPassword(v: BodyValidator, field: string, password: string | undefined, email: string, displayName: string): void {
  if (password === undefined || v.errors[field]) return;
  const problems = passwordPolicyViolations(password, email, displayName);
  if (problems.length > 0) v.fail(field, problems.join('; '));
}

function requireUuid(id: unknown): string {
  // Also keeps malformed ids away from Postgres, which would reject the cast.
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) throw notFound();
  return id;
}

// --- Rows and response shapes -------------------------------------------------

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  display_name: string;
  email_verified: boolean;
  contact_phone: string | null;
  created_at: Date;
}

interface AddressRow {
  id: string;
  user_id: string;
  line1: string;
  line2: string | null;
  city: string;
  region: string;
  postal_code: string;
  country: string;
  is_default: boolean;
}

const USER_COLUMNS = 'id, email, password_hash, display_name, email_verified, contact_phone, created_at';
const ADDRESS_COLUMNS = 'id, user_id, line1, line2, city, region, postal_code, country, is_default';

/** The OpenAPI `User` schema. Never includes the password hash. */
function toUser(row: UserRow) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    emailVerified: row.email_verified,
    contactPhone: row.contact_phone,
    createdAt: row.created_at.toISOString(),
  };
}

/** The OpenAPI `InternalAddress` schema. */
function toInternalAddress(row: AddressRow) {
  return {
    id: row.id,
    line1: row.line1,
    line2: row.line2,
    city: row.city,
    region: row.region,
    postalCode: row.postal_code,
    country: row.country,
  };
}

/** The OpenAPI `Address` schema. */
function toAddress(row: AddressRow) {
  return { ...toInternalAddress(row), isDefault: row.is_default };
}

async function queryRows<T>(db: Db, text: string, values?: unknown[]): Promise<T[]> {
  const { rows } = await db.query(text, values);
  return rows as T[];
}

// --- Opaque single-use tokens (email verification, password reset) -----------

/** A token to email, and the hash of it to store (so a DB leak exposes no usable links). */
function newOpaqueToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashOpaqueToken(token) };
}

function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// --- JWTs (Auth ICD §4.3, Tables 5-1 and 5-2) ---------------------------------

export type TokenType = 'access' | 'refresh';

export interface AccessClaims extends JwtPayload {
  sub: string;
  email: string;
  email_verified: boolean;
  token_type: 'access';
  jti: string;
}

export interface RefreshClaims extends JwtPayload {
  sub: string;
  token_type: 'refresh';
  jti: string;
  iat: number;
  exp: number;
}

/**
 * Verifies a JWT this service issued: signature (RS256 only, so an "alg: none"
 * or HS256-with-the-public-key token is rejected), issuer, expiry, and
 * token_type. Throws TOKEN_EXPIRED or TOKEN_INVALID.
 */
export function verifyToken(token: string, publicKey: string, type: 'access', options?: { ignoreExpiration?: boolean }): AccessClaims;
export function verifyToken(token: string, publicKey: string, type: 'refresh', options?: { ignoreExpiration?: boolean }): RefreshClaims;
export function verifyToken(
  token: string,
  publicKey: string,
  type: TokenType,
  { ignoreExpiration = false }: { ignoreExpiration?: boolean } = {},
): AccessClaims | RefreshClaims {
  let payload: string | JwtPayload;
  try {
    payload = jwt.verify(token, publicKey, { algorithms: ['RS256'], issuer: ISSUER, ignoreExpiration });
  } catch (err) {
    throw err instanceof jwt.TokenExpiredError ? tokenExpired() : tokenInvalid();
  }
  if (
    typeof payload === 'string' ||
    payload.token_type !== type ||
    typeof payload.sub !== 'string' ||
    typeof payload.jti !== 'string'
  ) {
    throw tokenInvalid();
  }
  return payload as AccessClaims | RefreshClaims;
}

function bearerToken(req: Request): string | undefined {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(req.get('authorization') ?? '');
  return match?.[1];
}

/** res.locals.auth, set by the requireAccessToken middleware. */
function authClaims(res: Response): AccessClaims {
  return res.locals.auth as AccessClaims;
}

// --- The app ------------------------------------------------------------------

export interface AuthOptions {
  /** Defaults to configFromEnv(). */
  config?: AuthConfig;
  /** Defaults to consoleNotifier. */
  notifier?: Notifier;
}

/**
 * Builds the Express app. The database, config, and notifier are injected so
 * tests can supply stubs.
 */
export function createApp(db: Db, { config = configFromEnv(), notifier = consoleNotifier }: AuthOptions = {}): Express {
  const app = express();
  app.set('trust proxy', config.trustProxy);

  app.use(createHealthRouter(db));
  app.use(express.json({ limit: '16kb' }));

  // --- helpers that need config/db ---

  // FR-1.8: signed (RS256) JWT access token.
  // FR-1.10: limited, configurable lifetime.
  function signAccessToken(user: Pick<UserRow, 'id' | 'email' | 'email_verified'>): string {
    return jwt.sign({ email: user.email, email_verified: user.email_verified, token_type: 'access' }, config.privateKey, {
      algorithm: 'RS256',
      expiresIn: config.accessTokenTtlSeconds,
      issuer: ISSUER,
      subject: user.id,
      jwtid: randomUUID(),
    });
  }

  // FR-1.9: refresh token issued at authentication.
  // FR-1.11: its own, longer configurable lifetime.
  /** Signs a refresh token and records its jti so it can be revoked (Auth ICD §4.2 refresh_tokens). */
  async function issueRefreshToken(userId: string): Promise<string> {
    const jti = randomUUID();
    const token = jwt.sign({ token_type: 'refresh' }, config.privateKey, {
      algorithm: 'RS256',
      expiresIn: config.refreshTokenTtlSeconds,
      issuer: ISSUER,
      subject: userId,
      jwtid: jti,
    });
    const { iat, exp } = jwt.decode(token) as RefreshClaims;
    await db.query(
      `INSERT INTO auth.refresh_tokens (jti, user_id, issued_at, expires_at)
       VALUES ($1, $2, to_timestamp($3), to_timestamp($4))`,
      [jti, userId, iat, exp],
    );
    return token;
  }

  /** Rejects the request unless it carries a valid access token; sets res.locals.auth. */
  function requireAccessToken(req: Request, res: Response, next: NextFunction): void {
    const token = bearerToken(req);
    if (!token) throw unauthorized();
    res.locals.auth = verifyToken(token, config.publicKey, 'access');
    next();
  }

  // FR-1.13: compared against when the email isn't registered, so a login for
  // an unknown email takes as long as one with a wrong password.
  let dummyHash: Promise<string> | undefined;
  const getDummyHash = () => (dummyHash ??= bcrypt.hash(randomUUID(), config.bcryptRounds));

  /**
   * Loads an address, enforcing the IDOR rule (Auth ICD §7.2): its owner must be the
   * token's subject. Checked before anything about the address is returned.
   * SRS §3.6.3 (owner-only access). Auth ICD v1.2 §7.2 requires a uniform 403 for
   * missing and non-owned addresses; a missing or malformed id gets 404 here.
   */
  async function loadOwnedAddress(addressId: unknown, userId: string): Promise<AddressRow> {
    const [row] = await queryRows<AddressRow>(db, `SELECT ${ADDRESS_COLUMNS} FROM auth.addresses WHERE id = $1`, [
      requireUuid(addressId),
    ]);
    if (!row) throw notFound();
    if (row.user_id !== userId) throw forbidden();
    return row;
  }

  // --- /auth: public routes (behind the API Gateway) ---

  const auth = Router();

  // AUTH-EXT-01 register account
  // FR-1.1: register with email, password, and display name.
  // FR-1.2, FR-1.4: email format and password policy checked.
  // FR-1.3: email not already registered (409 EMAIL_ALREADY_EXISTS).
  // FR-1.5: sends the email-verification message.
  // FR-1.6: issues the time-limited verification token.
  auth.post('/register', async (req: Request, res: Response) => {
    const v = new BodyValidator(req);
    const email = v.email();
    const displayName = v.string('displayName', { maxLength: 100 });
    const password = v.string('password', { trim: false, maxLength: 256 });
    checkPassword(v, 'password', password, email ?? '', displayName ?? '');
    v.check();

    const passwordHash = await bcrypt.hash(password, config.bcryptRounds);
    const { token, hash } = newOpaqueToken();
    // One statement, so the user never exists without a verification token.
    const [row] = await queryRows<UserRow & { token_expires_at: Date }>(
      db,
      `WITH new_user AS (
         INSERT INTO auth.users (email, password_hash, display_name)
         VALUES ($1, $2, $3)
         ON CONFLICT (email) DO NOTHING
         RETURNING ${USER_COLUMNS}
       ), new_token AS (
         INSERT INTO auth.email_verification_tokens (token, user_id, expires_at)
         SELECT $4, id, now() + make_interval(secs => $5) FROM new_user
         RETURNING expires_at
       )
       SELECT new_user.*, new_token.expires_at AS token_expires_at FROM new_user, new_token`,
      [email, passwordHash, displayName, hash, config.emailVerificationTtlSeconds],
    );
    if (!row) throw new AuthError(409, 'EMAIL_ALREADY_EXISTS', 'An account with that email already exists.');

    notify(notifier, {
      to: row.email,
      template: 'EMAIL_VERIFICATION',
      data: { displayName: row.display_name, token, expiresAt: row.token_expires_at.toISOString() },
    });
    res.status(201).json({ user: toUser(row) });
  });

  // AUTH-EXT-02 verify email address
  // FR-1.6: verify the email via the time-limited, single-use token.
  auth.post('/verify', async (req: Request, res: Response) => {
    const v = new BodyValidator(req);
    const token = v.string('token', { maxLength: 512 });
    v.check();
    const hash = hashOpaqueToken(token);

    // Consume the token and verify the user in one statement; the WHERE
    // clause makes a concurrent second use find nothing to consume.
    const [verified] = await queryRows<{ id: string }>(
      db,
      `WITH consumed AS (
         UPDATE auth.email_verification_tokens SET used_at = now()
         WHERE token = $1 AND used_at IS NULL AND expires_at > now()
         RETURNING user_id
       )
       UPDATE auth.users SET email_verified = TRUE
       WHERE id IN (SELECT user_id FROM consumed)
       RETURNING id`,
      [hash],
    );
    if (verified) {
      res.json({ verified: true, userId: verified.id });
      return;
    }

    // Nothing consumed: tell unknown tokens apart from used/expired ones.
    const [existing] = await queryRows(db, 'SELECT 1 FROM auth.email_verification_tokens WHERE token = $1', [hash]);
    throw existing ? tokenExpired(410) : tokenInvalid(400);
  });

  // AUTH-EXT-03 authenticate (login)
  // FR-1.7: authenticate by email and password.
  // FR-1.8, FR-1.9: issue access and refresh tokens on success.
  // FR-1.12: reject invalid credentials.
  // FR-1.13: same response whether email or password was wrong.
  // FR-1.14: lock after three failures, per account and per source IP.
  auth.post('/login', async (req: Request, res: Response) => {
    const v = new BodyValidator(req);
    const email = v.string('email', { maxLength: 254 })?.toLowerCase();
    const password = v.string('password', { trim: false, maxLength: 256 });
    v.check();

    // Auth ICD §7.4: failures are tracked per account AND per source IP.
    // Keying the account by email (not user id) treats unregistered emails the
    // same as registered ones, so lockouts reveal nothing about which exist.
    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const keys = [`account:${email}`, `ip:${ip}`];

    const locked = await queryRows(
      db,
      'SELECT 1 FROM auth.auth_failure_counters WHERE account_key = ANY($1::text[]) AND locked_until > now()',
      [keys],
    );
    if (locked.length > 0) throw accountLocked();

    const [user] = await queryRows<UserRow>(db, `SELECT ${USER_COLUMNS} FROM auth.users WHERE email = $1`, [email]);
    const passwordOk = await bcrypt.compare(password, user?.password_hash ?? (await getDummyHash()));

    if (!user || !passwordOk) {
      // Increment both counters and apply the lock in one atomic statement.
      // A lock that has run out starts the count over.
      await db.query(
        `INSERT INTO auth.auth_failure_counters AS c (account_key, source_ip, failure_count, locked_until)
         SELECT key, $2, 1, CASE WHEN 1 >= $3 THEN now() + make_interval(secs => $4) END
         FROM unnest($1::text[]) AS key
         ON CONFLICT (account_key) DO UPDATE SET
           source_ip = EXCLUDED.source_ip,
           failure_count = CASE WHEN c.locked_until <= now() THEN 1 ELSE c.failure_count + 1 END,
           locked_until = CASE
             WHEN c.locked_until > now() THEN c.locked_until
             WHEN c.locked_until IS NULL AND c.failure_count + 1 >= $3 THEN now() + make_interval(secs => $4)
           END`,
        [keys, ip, config.maxLoginFailures, config.lockoutSeconds],
      );
      // Identical whichever of email/password was wrong.
      throw invalidCredentials();
    }

    await db.query('DELETE FROM auth.auth_failure_counters WHERE account_key = ANY($1::text[])', [keys]);
    res.json({
      accessToken: signAccessToken(user),
      refreshToken: await issueRefreshToken(user.id),
      tokenType: 'Bearer',
      expiresIn: config.accessTokenTtlSeconds,
      user: toUser(user),
    });
  });

  // AUTH-EXT-04 refresh access token
  // FR-1.9: renew an expired access token without re-entering credentials.
  auth.post('/refresh', async (req: Request, res: Response) => {
    const v = new BodyValidator(req);
    const refreshToken = v.string('refreshToken', { maxLength: 4096 });
    v.check();

    const claims = verifyToken(refreshToken, config.publicKey, 'refresh');
    // The signature proves we issued it; the table says whether it's been revoked.
    const [user] = await queryRows<UserRow>(
      db,
      `SELECT ${USER_COLUMNS.split(', ').map((c) => `u.${c}`).join(', ')}
       FROM auth.refresh_tokens r JOIN auth.users u ON u.id = r.user_id
       WHERE r.jti = $1 AND r.user_id = $2 AND r.revoked_at IS NULL AND r.expires_at > now()`,
      [requireUuidOr(claims.jti, tokenInvalid), claims.sub],
    );
    if (!user) throw tokenInvalid();

    // Fresh claims, so a newly verified email shows up in the new token.
    res.json({ accessToken: signAccessToken(user), tokenType: 'Bearer', expiresIn: config.accessTokenTtlSeconds });
  });

  // AUTH-EXT-05 logout
  // FR-1.22: log out, invalidating the session's refresh token. (ICD v1.2
  // requires 401 TOKEN_INVALID for a bad refresh token; this returns 400.)
  auth.post('/logout', requireAccessToken, async (req: Request, res: Response) => {
    const v = new BodyValidator(req);
    const refreshToken = v.string('refreshToken', { maxLength: 4096 });
    v.check();
    const { sub } = authClaims(res);

    let claims: RefreshClaims;
    try {
      // An expired refresh token is harmless to revoke, so allow it.
      claims = verifyToken(refreshToken, config.publicKey, 'refresh', { ignoreExpiration: true });
    } catch {
      throw tokenInvalid(400);
    }
    if (claims.sub !== sub) throw tokenInvalid(400);

    const revoked = await queryRows(
      db,
      `UPDATE auth.refresh_tokens SET revoked_at = now()
       WHERE jti = $1 AND user_id = $2 AND revoked_at IS NULL
       RETURNING jti`,
      [requireUuidOr(claims.jti, () => tokenInvalid(400)), sub],
    );
    if (revoked.length === 0) throw tokenInvalid(400);
    res.status(204).end();
  });

  // AUTH-EXT-06 request password reset
  // FR-1.17: email a password-reset link to the registered address.
  auth.post('/password-reset/request', async (req: Request, res: Response) => {
    const v = new BodyValidator(req);
    const email = v.email();
    v.check();

    const [user] = await queryRows<Pick<UserRow, 'id' | 'email' | 'display_name'>>(
      db,
      'SELECT id, email, display_name FROM auth.users WHERE email = $1',
      [email],
    );
    if (user) {
      const { token, hash } = newOpaqueToken();
      const [row] = await queryRows<{ expires_at: Date }>(
        db,
        `INSERT INTO auth.password_reset_tokens (token, user_id, expires_at)
         VALUES ($1, $2, now() + make_interval(secs => $3))
         RETURNING expires_at`,
        [hash, user.id, config.passwordResetTtlSeconds],
      );
      notify(notifier, {
        to: user.email,
        template: 'PASSWORD_RESET',
        data: { displayName: user.display_name, token, expiresAt: row!.expires_at.toISOString() },
      });
    }
    // Identical either way, so this can't be used to discover accounts.
    res.status(202).json({ message: 'If an account with that email exists, a reset link has been sent.' });
  });

  // AUTH-EXT-07 confirm password reset
  // FR-1.18: set a new password with a time-limited, single-use reset token.
  // FR-1.4: the new password must meet the password policy.
  auth.post('/password-reset/confirm', async (req: Request, res: Response) => {
    const v = new BodyValidator(req);
    const token = v.string('token', { maxLength: 512 });
    const newPassword = v.string('newPassword', { trim: false, maxLength: 256 });
    v.check();
    const hash = hashOpaqueToken(token);

    const [found] = await queryRows<{ usable: boolean; email: string; display_name: string }>(
      db,
      `SELECT (t.used_at IS NULL AND t.expires_at > now()) AS usable, u.email, u.display_name
       FROM auth.password_reset_tokens t JOIN auth.users u ON u.id = t.user_id
       WHERE t.token = $1`,
      [hash],
    );
    if (!found) throw tokenInvalid(400);
    if (!found.usable) throw tokenExpired(410);

    // A policy failure leaves the token unused, so the user can try again.
    checkPassword(v, 'newPassword', newPassword, found.email, found.display_name);
    v.check();

    const passwordHash = await bcrypt.hash(newPassword, config.bcryptRounds);
    // Consume the token, set the password, and revoke every refresh token in
    // one statement, so they happen together or not at all (Auth ICD §4.2).
    const [reset] = await queryRows<{ id: string }>(
      db,
      `WITH consumed AS (
         UPDATE auth.password_reset_tokens SET used_at = now()
         WHERE token = $1 AND used_at IS NULL AND expires_at > now()
         RETURNING user_id
       ), updated AS (
         UPDATE auth.users SET password_hash = $2
         WHERE id IN (SELECT user_id FROM consumed)
         RETURNING id
       ), revoked AS (
         UPDATE auth.refresh_tokens SET revoked_at = now()
         WHERE user_id IN (SELECT user_id FROM consumed) AND revoked_at IS NULL
       )
       SELECT id FROM updated`,
      [hash, passwordHash],
    );
    // Someone else used the token between our check and the update.
    if (!reset) throw tokenExpired(410);
    res.json({ success: true });
  });

  // AUTH-EXT-08 retrieve profile
  // FR-1.15: view profile information.
  // FR-1.6 (partial: Auth ICD v1.2 requires 403 EMAIL_NOT_VERIFIED for
  // unverified accounts; email_verified is not checked here).
  auth.get('/profile', requireAccessToken, async (_req: Request, res: Response) => {
    const [user] = await queryRows<UserRow>(db, `SELECT ${USER_COLUMNS} FROM auth.users WHERE id = $1`, [
      authClaims(res).sub,
    ]);
    // A valid token for an account that no longer exists.
    if (!user) throw unauthorized();
    res.json(toUser(user));
  });

  // AUTH-EXT-09 update profile
  // FR-1.15: update name and contact details.
  // FR-1.6 (partial: Auth ICD v1.2 requires 403 EMAIL_NOT_VERIFIED for
  // unverified accounts; email_verified is not checked here).
  auth.put('/profile', requireAccessToken, async (req: Request, res: Response) => {
    const v = new BodyValidator(req);
    const displayName = v.string('displayName', { required: false, maxLength: 100 });
    const contactPhone = v.string('contactPhone', {
      required: false,
      nullable: true,
      maxLength: 32,
      pattern: PHONE_PATTERN,
      patternMessage: 'must be a phone number (digits, spaces, and + ( ) - .)',
    });
    v.check();

    const [user] = await queryRows<UserRow>(
      db,
      `UPDATE auth.users SET
         display_name = COALESCE($2, display_name),
         contact_phone = CASE WHEN $3::boolean THEN $4 ELSE contact_phone END
       WHERE id = $1
       RETURNING ${USER_COLUMNS}`,
      [authClaims(res).sub, displayName ?? null, v.has('contactPhone'), contactPhone ?? null],
    );
    if (!user) throw unauthorized();
    res.json(toUser(user));
  });

  // AUTH-EXT-10 list saved addresses
  // FR-1.16: view saved shipping addresses.
  // FR-4.4: the list a registered user picks a saved address from.
  auth.get('/addresses', requireAccessToken, async (_req: Request, res: Response) => {
    const rows = await queryRows<AddressRow>(
      db,
      `SELECT ${ADDRESS_COLUMNS} FROM auth.addresses WHERE user_id = $1 ORDER BY is_default DESC, created_at, id`,
      [authClaims(res).sub],
    );
    res.json({ addresses: rows.map(toAddress) });
  });

  // FR-4.3 (in part): required address fields present and well-formed.
  /** Validates an AddressInput (all required) or AddressInputPartial body. */
  function readAddress(req: Request, partial: boolean) {
    const v = new BodyValidator(req);
    const required = !partial;
    const address = {
      line1: v.string('line1', { required, maxLength: 200 }),
      line2: v.string('line2', { required: false, nullable: true, minLength: 0, maxLength: 200 }),
      city: v.string('city', { required, maxLength: 100 }),
      region: v.string('region', { required, maxLength: 100 }),
      postalCode: v.string('postalCode', { required, maxLength: 20 }),
      country: v
        .string('country', {
          required,
          // The pattern pins it to 2 letters, with a clearer message than a length error.
          maxLength: 100,
          pattern: COUNTRY_PATTERN,
          patternMessage: 'must be an ISO 3166-1 alpha-2 code',
        })
        ?.toUpperCase(),
      isDefault: v.optionalBoolean('isDefault'),
      hasLine2: v.has('line2'),
    };
    v.check();
    // Store "" as null, so "no second line" has a single representation.
    return { ...address, line2: address.line2 || null };
  }

  // AUTH-EXT-11 add saved address
  // FR-1.16: add a saved shipping address.
  auth.post('/addresses', requireAccessToken, async (req: Request, res: Response) => {
    const a = readAddress(req, false);
    // Making this the default and un-defaulting the others happen together.
    const [row] = await queryRows<AddressRow>(
      db,
      `WITH cleared AS (
         UPDATE auth.addresses SET is_default = FALSE
         WHERE user_id = $1 AND is_default AND $8::boolean
       )
       INSERT INTO auth.addresses (user_id, line1, line2, city, region, postal_code, country, is_default)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING ${ADDRESS_COLUMNS}`,
      [authClaims(res).sub, a.line1, a.line2, a.city, a.region, a.postalCode, a.country, a.isDefault ?? false],
    );
    res.status(201).json(toAddress(row!));
  });

  // AUTH-EXT-12 update saved address
  // FR-1.16: update a saved shipping address.
  auth.put('/addresses/:addressId', requireAccessToken, async (req: Request, res: Response) => {
    const { sub } = authClaims(res);
    const existing = await loadOwnedAddress(req.params.addressId, sub);
    const a = readAddress(req, true);

    const [row] = await queryRows<AddressRow>(
      db,
      `WITH cleared AS (
         UPDATE auth.addresses SET is_default = FALSE
         WHERE user_id = $2 AND id <> $1 AND is_default AND $9::boolean IS TRUE
       )
       UPDATE auth.addresses SET
         line1 = COALESCE($3, line1),
         line2 = CASE WHEN $4::boolean THEN $5 ELSE line2 END,
         city = COALESCE($6, city),
         region = COALESCE($7, region),
         postal_code = COALESCE($8, postal_code),
         is_default = COALESCE($9, is_default),
         country = COALESCE($10, country)
       WHERE id = $1 AND user_id = $2
       RETURNING ${ADDRESS_COLUMNS}`,
      [
        existing.id,
        sub,
        a.line1 ?? null,
        a.hasLine2,
        a.line2,
        a.city ?? null,
        a.region ?? null,
        a.postalCode ?? null,
        a.isDefault ?? null,
        a.country ?? null,
      ],
    );
    // Deleted between the ownership check and the update.
    if (!row) throw notFound();
    res.json(toAddress(row));
  });

  // AUTH-EXT-13 delete saved address
  // FR-1.16: delete a saved shipping address.
  auth.delete('/addresses/:addressId', requireAccessToken, async (req: Request, res: Response) => {
    const { sub } = authClaims(res);
    const existing = await loadOwnedAddress(req.params.addressId, sub);
    await db.query('DELETE FROM auth.addresses WHERE id = $1 AND user_id = $2', [existing.id, sub]);
    res.status(204).end();
  });

  app.use('/auth', auth);

  // --- /internal: service-to-service (Auth ICD §4.5), not routed by the API Gateway

  const internal = Router();

  // AUTH-INT-01. The caller (Checkout/Order) forwards the end user's bearer
  // JWT, so `sub` is the user on whose behalf it's asking.
  // FR-4.4: resolve the saved address selected at checkout. (ICD v1.2 path is
  // /internal/auth/addresses/{addressId} and requires X-Internal-Key; this is
  // mounted at /internal/addresses/:addressId and checks only the JWT.)
  internal.get('/addresses/:addressId', requireAccessToken, async (req: Request, res: Response) => {
    const row = await loadOwnedAddress(req.params.addressId, authClaims(res).sub);
    res.json(toInternalAddress(row));
  });

  app.use('/internal', internal);

  app.use(notFoundHandler);
  app.use(authErrorHandler);

  return app;
}

/** Like requireUuid, but with the error to throw when `id` isn't a UUID. */
function requireUuidOr(id: string, error: () => AuthError): string {
  if (!UUID_PATTERN.test(id)) throw error();
  return id;
}
