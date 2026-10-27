// Client for the Auth Service's saved-address lookup. Implements SRS v1.2
// (docs/srs.md) FR-4.4 (use a previously saved address at checkout).

import { ApiError } from '@ecommerce/shared';

import { forbidden, serviceUnavailable, unauthorized } from '../errors.ts';
import type { Address } from '../validation.ts';

/** The Auth Service's saved-address retrieval, AUTH-INT-01 (Checkout ICD v1.2 §5.4; FR-4.4). */
export interface AddressBook {
  /**
   * The saved address `addressId`, if it belongs to the user whose access
   * token is `accessToken`. Throws 403 FORBIDDEN if it belongs to someone
   * else, 404 RESOURCE_NOT_FOUND if there's no such address, and 503
   * SERVICE_UNAVAILABLE if the Auth Service can't be reached.
   */
  getSavedAddress(addressId: string, accessToken: string): Promise<Address>;
}

/** How long to wait for the Auth Service. */
export const ADDRESS_BOOK_TIMEOUT_MS = 2_000;

/**
 * AUTH-INT-01 over HTTP, forwarding the customer's own access token so the
 * Auth Service checks that they own the address (Checkout ICD §9.3, §9.5).
 * ICD v1.2 gaps, matching what the Auth Service implements today:
 *  - Path: v1.2 is GET /internal/auth/addresses/{addressId} with an
 *    X-Internal-Key header; this calls GET /internal/addresses/{addressId}
 *    without one.
 *  - Errors: v1.2 surfaces a uniform 403 FORBIDDEN whether the address is
 *    missing or someone else's, and maps an unreachable Auth Service to 502
 *    DEPENDENCY_UNAVAILABLE. This passes 404 RESOURCE_NOT_FOUND through and
 *    answers 503.
 */
export function httpAddressBook(authUrl: string, fetchFn: typeof fetch = fetch): AddressBook {
  return {
    async getSavedAddress(addressId, accessToken) {
      let res: Response;
      try {
        res = await fetchFn(`${authUrl}/internal/addresses/${encodeURIComponent(addressId)}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(ADDRESS_BOOK_TIMEOUT_MS),
        });
      } catch (err) {
        console.error('auth service unreachable:', (err as Error).message);
        throw serviceUnavailable();
      }

      if (!res.ok) {
        // Read the body so the connection is released back to the pool.
        await res.text();
        if (res.status === 401) throw unauthorized();
        if (res.status === 403) throw forbidden();
        if (res.status === 404) throw new ApiError(404, 'RESOURCE_NOT_FOUND', 'Address not found.');
        console.error(`auth service answered HTTP ${res.status} to an address lookup`);
        throw serviceUnavailable();
      }

      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      const text = (key: string) => (typeof body?.[key] === 'string' ? (body[key] as string) : undefined);
      const line1 = text('line1');
      const city = text('city');
      const region = text('region');
      const postalCode = text('postalCode');
      const country = text('country');
      if (!line1 || !city || !region || !postalCode || !country) {
        console.error('auth service answered an address lookup with an unexpected body');
        throw serviceUnavailable();
      }
      return { line1, line2: text('line2') ?? null, city, region, postalCode, country };
    },
  };
}
