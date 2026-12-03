// Saved-address field rules (Auth ICD v1.2 Table 5-5; docs/openapi/auth-service.yaml
// CountryCode, AddressCreateRequest, AddressUpdateRequest).
// FR-4.3 (in part): the country is an ISO 3166-1 alpha-2 code and the postal
// code is well-formed for that country.

// The ISO 3166-1 list is shared with the Checkout Service (packages/shared).
export { ISO_3166_1_ALPHA_2, isCountryCode } from '@ecommerce/shared';

// Table 5-5: "postal_code ... format validated per destination country".
const POSTAL_PATTERNS: Readonly<Record<string, RegExp>> = {
  // ZIP or ZIP+4.
  US: /^\d{5}(-\d{4})?$/,
  // A1A 1A1 (letters D, F, I, O, Q, U never appear; W and Z never first).
  CA: /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z] ?\d[ABCEGHJ-NPRSTV-Z]\d$/i,
  // Outward code (A9, A99, A9A, AA9, AA99, AA9A) + inward code (9AA).
  GB: /^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/i,
};

/** Every other country: 3-10 letters, digits, spaces, or hyphens. */
const GENERIC_POSTAL_PATTERN = /^[A-Za-z0-9 -]{3,10}$/;

/** True if `postalCode` is well-formed for `country` (an ISO 3166-1 alpha-2 code). */
export function isValidPostalCode(postalCode: string, country: string): boolean {
  return (POSTAL_PATTERNS[country] ?? GENERIC_POSTAL_PATTERN).test(postalCode);
}
