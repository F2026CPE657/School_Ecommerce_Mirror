/**
 * The page's calls to the Auth Service, through the gateway under /api/auth
 * (ICD AUTH-EXT-01 register, AUTH-EXT-03 login, AUTH-EXT-05 logout;
 * docs/openapi/auth-service.yaml). FR-1.1, FR-1.7, FR-1.22.
 */

import { ApiRequestError } from './api.ts';

/** The User object returned by register and login (OpenAPI User). */
export interface User {
  id: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  contactPhone: string | null;
  createdAt: string;
}

/** A signed-in session: the LoginResponse minus tokenType. */
export interface Session {
  accessToken: string;
  refreshToken: string;
  /** Access-token lifetime in seconds. */
  expiresIn: number;
  user: User;
}

export interface Registration {
  email: string;
  displayName: string;
  password: string;
}

export interface Credentials {
  email: string;
  password: string;
}

/** What the account pages need from the backend; tests pass a fake. */
export interface AuthApi {
  register(input: Registration): Promise<User>;
  login(input: Credentials): Promise<Session>;
  logout(session: Session): Promise<void>;
  /** A new access token for the session (AUTH-EXT-04); rejects if the refresh token is no good. */
  refresh(session: Session): Promise<Session>;
}

/**
 * A failed call, with the per-field problems of a VALIDATION_ERROR
 * (`details.fields`, e.g. { password: "must contain a symbol" }).
 */
export class AuthRequestError extends ApiRequestError {
  readonly fields: Record<string, string>;

  constructor(status: number, code: string | undefined, message: string, fields: Record<string, string> = {}) {
    super(status, code, message);
    this.name = 'AuthRequestError';
    this.fields = fields;
  }
}

/** The real calls, through the gateway at /api. */
export function httpAuthApi(fetchFn: typeof fetch = (...args) => fetch(...args)): AuthApi {
  async function post<T>(path: string, body: unknown, accessToken?: string): Promise<T> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

    let res: Response;
    try {
      res = await fetchFn(`/api/auth${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    } catch {
      throw new AuthRequestError(0, undefined, "Couldn't reach the server. Check your connection and try again.");
    }
    if (res.status === 204) return undefined as T;

    const payload = (await res.json().catch(() => undefined)) as unknown;
    if (!res.ok) throw toError(res.status, payload);
    return payload as T;
  }

  return {
    async register(input) {
      const { user } = await post<{ user: User }>('/register', input);
      return user;
    },
    async login(input) {
      const { accessToken, refreshToken, expiresIn, user } = await post<Session & { tokenType: string }>(
        '/login',
        input,
      );
      return { accessToken, refreshToken, expiresIn, user };
    },
    async logout(session) {
      await post<void>('/logout', { refreshToken: session.refreshToken }, session.accessToken);
    },
    async refresh(session) {
      const { accessToken, expiresIn } = await post<{ accessToken: string; expiresIn: number }>('/refresh', {
        refreshToken: session.refreshToken,
      });
      return { ...session, accessToken, expiresIn };
    },
  };
}

/** Friendlier wording for the codes the account pages can get back. */
const MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: 'Incorrect email or password.',
  ACCOUNT_LOCKED: 'Too many failed sign-in attempts. Wait a few minutes and try again.',
  EMAIL_ALREADY_EXISTS: 'An account with that email already exists. Try signing in instead.',
  VALIDATION_ERROR: 'Please fix the highlighted fields.',
  RATE_LIMITED: 'Too many requests. Wait a moment and try again.',
};

function toError(status: number, payload: unknown): AuthRequestError {
  const error = (payload as { error?: { code?: string; message?: string; details?: { fields?: unknown } } } | undefined)
    ?.error;
  const code = error?.code;
  const fields = isStringRecord(error?.details?.fields) ? error.details.fields : {};
  const message =
    (code && MESSAGES[code]) ??
    (status >= 500 ? 'The server is having trouble right now. Try again shortly.' : undefined) ??
    error?.message ??
    `Request failed (HTTP ${status}).`;
  return new AuthRequestError(status, code, message, fields);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return typeof value === 'object' && value !== null && Object.values(value).every((v) => typeof v === 'string');
}

// --- The password policy, checked as the user types -----------------------------

/**
 * The Auth ICD Table 5-3 password rules (the same as the Auth Service's
 * passwordPolicyViolations), so the form can show them before submitting.
 * The server still checks; this is only a guide.
 */
export function passwordRules(password: string, email: string, displayName: string): { label: string; ok: boolean }[] {
  const lower = password.toLowerCase();
  const localPart = email.split('@')[0]?.trim().toLowerCase() ?? '';
  const name = displayName.trim().toLowerCase();
  return [
    { label: 'At least 8 characters', ok: password.length >= 8 },
    { label: 'An uppercase letter', ok: /[A-Z]/.test(password) },
    { label: 'A lowercase letter', ok: /[a-z]/.test(password) },
    { label: 'A number', ok: /[0-9]/.test(password) },
    { label: 'A symbol', ok: /[^A-Za-z0-9]/.test(password) },
    {
      label: "Doesn't contain your email or name",
      ok: password.length > 0 && !(localPart && lower.includes(localPart)) && !(name && lower.includes(name)),
    },
  ];
}

// --- Remembering the session across page reloads -------------------------------

const SESSION_KEY = 'freshcart.session';

/**
 * The saved session, if any. Kept in sessionStorage, so it lasts until the tab
 * closes. Storage can be unavailable (private windows), hence the try/catch.
 */
export function loadSession(storage: Storage | undefined = globalThis.sessionStorage): Session | undefined {
  try {
    const raw = storage?.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session) : undefined;
  } catch {
    return undefined;
  }
}

export function saveSession(
  session: Session | undefined,
  storage: Storage | undefined = globalThis.sessionStorage,
): void {
  try {
    if (session) storage?.setItem(SESSION_KEY, JSON.stringify(session));
    else storage?.removeItem(SESSION_KEY);
  } catch {
    // Not remembered; the user stays signed in until reload.
  }
}
