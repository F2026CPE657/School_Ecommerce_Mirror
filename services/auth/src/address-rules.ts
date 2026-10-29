// Saved-address field rules (Auth ICD v1.2 Table 5-5; docs/openapi/auth-service.yaml
// CountryCode, AddressCreateRequest, AddressUpdateRequest).
// FR-4.3 (in part): the country is an ISO 3166-1 alpha-2 code and the postal
// code is well-formed for that country.

/** The 249 officially assigned ISO 3166-1 alpha-2 codes. */
export const ISO_3166_1_ALPHA_2: ReadonlySet<string> = new Set(
  (
    'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ ' +
    'BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
    'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ ' +
    'DE DJ DK DM DO DZ ' +
    'EC EE EG EH ER ES ET ' +
    'FI FJ FK FM FO FR ' +
    'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY ' +
    'HK HM HN HR HT HU ' +
    'ID IE IL IM IN IO IQ IR IS IT ' +
    'JE JM JO JP ' +
    'KE KG KH KI KM KN KP KR KW KY KZ ' +
    'LA LB LC LI LK LR LS LT LU LV LY ' +
    'MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' +
    'NA NC NE NF NG NI NL NO NP NR NU NZ ' +
    'OM ' +
    'PA PE PF PG PH PK PL PM PN PR PS PT PW PY ' +
    'QA ' +
    'RE RO RS RU RW ' +
    'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ ' +
    'TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
    'UA UG UM US UY UZ ' +
    'VA VC VE VG VI VN VU ' +
    'WF WS ' +
    'YE YT ' +
    'ZA ZM ZW'
  ).split(' '),
);

/** True if `code` (already upper-cased) is an assigned ISO 3166-1 alpha-2 code. */
export function isCountryCode(code: string): boolean {
  return ISO_3166_1_ALPHA_2.has(code);
}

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
