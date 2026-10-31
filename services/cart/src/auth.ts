import { INTERNAL_CALLERS as ALL_INTERNAL_CALLERS } from '@ecommerce/shared';
import type { AccessTokenKeys } from '@ecommerce/shared';

/**
 * How client access tokens on /cart/* are verified (ICD §4; see
 * AccessTokenKeys): with jwtPublicKey (JWT_PUBLIC_KEY), the Auth Service's
 * RS256 tokens; otherwise HS256 tokens signed with jwtSecret (JWT_SECRET).
 * With neither, every Authorization header is rejected; guests still work.
 */
export interface AuthConfig extends AccessTokenKeys {
  /**
   * HS256 secret for service-to-service tokens (ICD §5.4, §9.4), both those
   * Checkout sends to /internal/* and those this service sends to Product
   * Search. Unset: every /internal/* request is rejected.
   */
  serviceJwtSecret?: string;
}

/** The services allowed to call /internal/* (ICD §5.4), from the shared registry. */
export const INTERNAL_CALLERS = ALL_INTERNAL_CALLERS.cart;
