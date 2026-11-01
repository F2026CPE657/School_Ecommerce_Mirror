// Cart Service credential configuration. No SRS functional requirement (SRS
// v1.2 §3.6.3 security, docs/srs.md). Access tokens are verified by the shared
// RS256 verifier with the Auth Service's public key (SDD v1.2 §4.5.2); internal
// routes require the shared X-Internal-Key.

export interface AuthConfig {
  /**
   * JWT_PUBLIC_KEY: the Auth Service's PEM public key, for verifying customer
   * access tokens (Cart ICD §4). Any missing, invalid, or expired token on a
   * request that sends one is 401 UNAUTHORIZED (SDD §5.4).
   */
  jwtPublicKey: string;
  /**
   * INTERNAL_API_KEY: the X-Internal-Key that callers of /internal/* must send
   * (Cart ICD §5.4), and that this service sends to Product Search
   * (PCAT-INT-01).
   */
  internalApiKey: string;
}
