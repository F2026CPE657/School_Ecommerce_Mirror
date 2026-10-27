// Cart Service token configuration. No SRS functional requirement (SRS v1.2
// §3.6.3 security, docs/srs.md). v1.2 §3.5/§3.6.3 require RS256 access tokens
// and a shared internal API key on internal routes; this still uses HS256
// secrets for both.

export interface AuthConfig {
  /**
   * HS256 secret for client access tokens issued by the Auth Service (Cart ICD §4).
   * Unset: every Authorization header on /cart/* is rejected; guests still work.
   */
  jwtSecret?: string;
  /**
   * HS256 secret for service-to-service tokens (Cart ICD §5.4, §9.4), both those
   * Checkout sends to /internal/* and those this service sends to Product
   * Search. Unset: every /internal/* request is rejected.
   */
  serviceJwtSecret?: string;
}

/** The `sub` of the only service allowed to call /internal/* (Cart ICD §5.4). */
export const INTERNAL_CALLERS: readonly string[] = ['checkout'];
