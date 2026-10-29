// Client for the Auth Service's saved-address lookup. Implements SRS v1.2
// (docs/srs.md) FR-4.4 (use a previously saved address at checkout).
// "ICD" and bare § references here are to the Checkout/Order Service ICD
// v1.2 (docs/icd/checkout-order-service.md).

import { internalHeaders } from '@ecommerce/shared';

import { dependencyUnavailable, forbidden } from '../errors.ts';
import type { Address } from '../validation.ts';

/** The Auth Service's saved-address retrieval, AUTH-INT-01 (§5.4; FR-4.4). */
export interface AddressBook {
  /**
   * The saved address `addressId`, if it belongs to the user whose access
   * token is `accessToken`. Throws 403 FORBIDDEN, passed through unchanged
   * from the Auth Service, whether the address is missing or someone else's
   * (§9.3), and 502 DEPENDENCY_UNAVAILABLE if the Auth Service can't be
   * reached or answers anything else.
   */
  getSavedAddress(addressId: string, accessToken: string): Promise<Address>;
}

/** How long to wait for the Auth Service. */
export const ADDRESS_BOOK_TIMEOUT_MS = 2_000;

/**
 * AUTH-INT-01 over HTTP (§5.4): GET /internal/auth/addresses/{addressId}
 * with the X-Internal-Key header (`internalApiKey`, INTERNAL_API_KEY) and the
 * customer's own access token forwarded, so the Auth Service checks that they
 * own the address (§9.3, §9.5; SDD §4.5.2). 403 FORBIDDEN is surfaced
 * unchanged; an unreachable Auth Service, a timeout, any other non-OK status,
 * or an unexpected body is 502 DEPENDENCY_UNAVAILABLE.
 */
export function httpAddressBook(authUrl: string, internalApiKey: string, fetchFn: typeof fetch = fetch): AddressBook {
  return {
    async getSavedAddress(addressId, accessToken) {
      let res: Response;
      try {
        res = await fetchFn(`${authUrl}/internal/auth/addresses/${encodeURIComponent(addressId)}`, {
          headers: internalHeaders(internalApiKey, { accessToken }),
          signal: AbortSignal.timeout(ADDRESS_BOOK_TIMEOUT_MS),
        });
      } catch (err) {
        console.error('auth service unreachable:', (err as Error).message);
        throw dependencyUnavailable();
      }

      if (!res.ok) {
        // Read the body so the connection is released back to the pool.
        await res.text().catch(() => '');
        if (res.status === 403) throw forbidden();
        console.error(`auth service answered HTTP ${res.status} to an address lookup`);
        throw dependencyUnavailable();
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
        throw dependencyUnavailable();
      }
      return { line1, line2: text('line2') ?? null, city, region, postalCode, country };
    },
  };
}
