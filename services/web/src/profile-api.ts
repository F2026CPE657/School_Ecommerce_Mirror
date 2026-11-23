/**
 * The signed-in user's profile and saved addresses, through the gateway under
 * /api/auth (Auth ICD AUTH-EXT-02, AUTH-EXT-08..13;
 * docs/openapi/auth-service.yaml). FR-1.6, FR-1.15, FR-1.16.
 *
 * The profile endpoints need a verified email address: until then they answer
 * EMAIL_NOT_VERIFIED, and `verifyEmail` takes the token from the
 * verification email.
 */

import { AuthRequestError } from './auth-api.ts';
import type { User } from './auth-api.ts';
import type { SavedAddress } from './checkout-api.ts';
import { sendAsShopper } from './client.ts';
import type { ErrorBody, ShopperCredentials } from './client.ts';

export interface ProfileChanges {
  displayName?: string;
  /** null clears it. */
  contactPhone?: string | null;
}

/** A new saved address (AddressCreateRequest), or the changed fields of one (AddressUpdateRequest). */
export interface AddressInput {
  line1: string;
  line2: string | null;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  isDefault?: boolean;
}

export interface ProfileApi {
  getProfile(): Promise<User>;
  updateProfile(changes: ProfileChanges): Promise<User>;
  listAddresses(): Promise<SavedAddress[]>;
  addAddress(address: AddressInput): Promise<SavedAddress>;
  updateAddress(addressId: string, changes: Partial<AddressInput>): Promise<SavedAddress>;
  deleteAddress(addressId: string): Promise<void>;
  /** AUTH-EXT-02: the token from the verification email. */
  verifyEmail(token: string): Promise<void>;
}

const MESSAGES: Record<string, string> = {
  EMAIL_NOT_VERIFIED: 'Verify your email address to manage your profile.',
  ONE_TIME_TOKEN_INVALID: "That verification code isn't valid. Check you copied all of it.",
  ONE_TIME_TOKEN_EXPIRED: 'That verification code has expired or was already used.',
  FORBIDDEN: "That address isn't available. Refresh the page.",
  VALIDATION_ERROR: 'Please fix the highlighted fields.',
  RATE_LIMITED: 'Too many requests. Wait a moment and try again.',
};

export function httpProfileApi(creds: ShopperCredentials): ProfileApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res;
    try {
      res = await sendAsShopper(creds, method, `/auth${path}`, { body });
    } catch {
      throw new AuthRequestError(0, undefined, "Couldn't reach the server. Check your connection and try again.");
    }
    if (!res.ok) throw toError(res.status, res.error, res.signedIn);
    return res.body as T;
  }

  return {
    getProfile: () => call('GET', '/profile'),
    updateProfile: (changes) => call('PUT', '/profile', changes),
    async listAddresses() {
      return (await call<{ addresses: SavedAddress[] }>('GET', '/addresses')).addresses;
    },
    addAddress: (address) => call('POST', '/addresses', address),
    updateAddress: (id, changes) => call('PUT', `/addresses/${encodeURIComponent(id)}`, changes),
    async deleteAddress(id) {
      await call('DELETE', `/addresses/${encodeURIComponent(id)}`);
    },
    async verifyEmail(token) {
      await call('POST', '/verify', { token });
    },
  };
}

function toError(status: number, error: ErrorBody | undefined, signedIn: boolean): AuthRequestError {
  const code = error?.code;
  const raw = error?.details?.fields;
  const fields =
    raw && typeof raw === 'object'
      ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'))
      : {};
  let message = code ? MESSAGES[code] : undefined;
  if (!message && (code === 'UNAUTHORIZED' || code === 'TOKEN_INVALID' || code === 'TOKEN_EXPIRED')) {
    message = signedIn ? 'Your session has expired. Sign in again.' : 'Please sign in.';
  }
  if (!message && status >= 500) message = 'Your account is having trouble right now. Try again shortly.';
  message ??= error?.message ?? `Request failed (HTTP ${status}).`;
  return new AuthRequestError(status, code, message, fields);
}

/** "+1 (256) 555-0142": an optional +, a digit, then 2–31 digits, spaces, ( ) - . (Auth's rule). */
const PHONE = /^\+?[0-9][0-9 ()\-.]{2,31}$/;

/** A problem with a typed phone number, or undefined; empty is fine (it clears the number). */
export function phoneProblem(phone: string): string | undefined {
  const p = phone.trim();
  if (!p) return undefined;
  return PHONE.test(p) ? undefined : 'Enter a phone number using digits, spaces, and + ( ) - .';
}
