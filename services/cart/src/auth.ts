export interface AuthConfig {
  /**
   * HS256 secret for client access tokens issued by the Auth Service (ICD §4).
   * Unset: every Authorization header on /cart/* is rejected; guests still work.
   */
  jwtSecret?: string;
  /**
   * HS256 secret for service-to-service tokens (ICD §5.4, §9.4), both those
   * Checkout sends to /internal/* and those this service sends to Product
   * Search. Unset: every /internal/* request is rejected.
   */
  serviceJwtSecret?: string;
}

/** The `sub` of the only service allowed to call /internal/* (ICD §5.4). */
export const INTERNAL_CALLERS: readonly string[] = ['checkout'];
