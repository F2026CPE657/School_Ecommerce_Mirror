// Cart Service tunables read from the environment. Implements the
// configurable guest-cart lifetime of SRS v1.2 FR-3.6 (docs/srs.md;
// Cart ICD v1.2 §4, Table 6-3).

/** GUEST_CART_TTL_SECONDS default: a guest cart lapses after a day unused. */
export const DEFAULT_GUEST_CART_TTL_SECONDS = 86_400;

/** The largest TTL the SQL accepts (a PostgreSQL integer, about 68 years). */
const MAX_GUEST_CART_TTL_SECONDS = 2_147_483_647;

/**
 * GUEST_CART_TTL_SECONDS: a positive whole number of seconds, or the default
 * when unset or empty. Anything else throws, so a bad value stops the
 * service at startup instead of being ignored.
 */
export function parseGuestCartTtlSeconds(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return DEFAULT_GUEST_CART_TTL_SECONDS;
  const seconds = Number(value);
  if (!/^\s*\d+\s*$/.test(value) || seconds < 1 || seconds > MAX_GUEST_CART_TTL_SECONDS) {
    throw new Error(`GUEST_CART_TTL_SECONDS must be a positive whole number of seconds, got "${value}"`);
  }
  return seconds;
}
