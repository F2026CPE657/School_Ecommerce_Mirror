/**
 * What every call that acts for the shopper has in common (Cart ICD §4,
 * Checkout ICD §4.1): it carries the signed-in user's access token and/or the
 * guest's X-Cart-Session-Token, keeps a guest token the service issues, and
 * refreshes an expired access token once before giving up.
 */

/** Where the guest cart token is kept between page loads. */
export interface TokenStore {
  get(): string | undefined;
  set(token: string | undefined): void;
}

const GUEST_TOKEN_KEY = 'freshcart.cartToken';

/**
 * The guest token in localStorage: a guest cart lasts a day without use
 * (GUEST_CART_TTL_SECONDS), longer than a tab. Storage can be unavailable
 * (private windows), hence the try/catch; then the cart lasts until reload.
 */
export function localTokenStore(storage: Storage | undefined = globalThis.localStorage): TokenStore {
  let memory: string | undefined;
  return {
    get() {
      try {
        return storage?.getItem(GUEST_TOKEN_KEY) ?? memory;
      } catch {
        return memory;
      }
    },
    set(token) {
      memory = token;
      try {
        if (token) storage?.setItem(GUEST_TOKEN_KEY, token);
        else storage?.removeItem(GUEST_TOKEN_KEY);
      } catch {
        // Kept in memory only.
      }
    },
  };
}

export const SESSION_TOKEN_HEADER = 'X-Cart-Session-Token';

/** Who is shopping, read fresh on every request. */
export interface ShopperCredentials {
  accessToken: () => string | undefined;
  /**
   * Called once when a service rejects the access token (it lasts 15
   * minutes): resolves with a fresh one to retry with, or undefined to give up.
   */
  refreshAccessToken?: () => Promise<string | undefined>;
  /** The guest cart token; shared by the cart and checkout clients. */
  tokens: TokenStore;
  fetch?: typeof fetch;
}

/** The error envelope every service answers with (SDD §5.4). */
export interface ErrorBody {
  code?: string;
  message?: string;
  details?: Record<string, unknown>;
}

/** A response from the API. `status` 0 means the server couldn't be reached. */
export interface ApiResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  /** The parsed JSON body, or undefined (204, or not JSON). */
  body: unknown;
  /** The error envelope's `error`, on a non-2xx answer that has one. */
  error: ErrorBody | undefined;
  /** Whether the request was sent with an access token. */
  signedIn: boolean;
}

/**
 * Sends one request to `/api${path}` as the shopper. Resolves with the
 * response, whatever its status; rejects only if the server can't be reached.
 */
export async function sendAsShopper(
  creds: ShopperCredentials,
  method: string,
  path: string,
  { body, headers: extra = {} }: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<ApiResponse> {
  const fetchFn = creds.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  async function attempt(retried: boolean): Promise<ApiResponse> {
    const headers: Record<string, string> = { ...extra };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const bearer = creds.accessToken();
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    const guest = creds.tokens.get();
    if (guest) headers[SESSION_TOKEN_HEADER] = guest;

    const res = await fetchFn(`/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    // A new guest cart (first visit, or the old one lapsed) comes with a new
    // token -- even on a request that then fails.
    const issued = res.headers.get(SESSION_TOKEN_HEADER);
    if (issued) creds.tokens.set(issued);

    if (res.status === 401 && bearer && !retried && creds.refreshAccessToken) {
      const fresh = await creds.refreshAccessToken().catch(() => undefined);
      if (fresh) return attempt(true);
    }

    const parsed = res.status === 204 ? undefined : ((await res.json().catch(() => undefined)) as unknown);
    const error = res.ok ? undefined : (parsed as { error?: ErrorBody } | undefined)?.error;
    return { status: res.status, ok: res.ok, headers: res.headers, body: parsed, error, signedIn: Boolean(bearer) };
  }

  return attempt(false);
}

/** A UUID v4, also where crypto.randomUUID is missing (plain-http origins). */
export function uuidV4(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** "4.99" -> "$4.99". */
export function formatMoney(amount: string, currency = 'USD'): string {
  return currency === 'USD' ? `$${amount}` : `${amount} ${currency}`;
}
