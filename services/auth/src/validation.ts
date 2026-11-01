import { ApiError } from '@ecommerce/shared';

import { isCountryCode, isValidPostalCode } from './address-rules.ts';
import { forbidden, oneTimeTokenInvalid, validationFailed } from './errors.ts';

// Request-body readers and validators for the Auth Service endpoints
// (docs/openapi/auth-service.yaml request schemas; Auth Service ICD v1.2
// Tables 5-3 and 5-5, §4.1, §7.2, docs/icd/auth-service.md). Each reader
// checks a JSON body and returns the typed input or throws the error the
// contract names (400 VALIDATION_ERROR with every failed field in
// `details.fields`, unless noted).
// FR-1.2: email format. FR-1.4: password policy. FR-4.3 (in part): saved
// address fields. FR-1.6, FR-1.18: one-time token shape.

// FR-1.2: email address must be syntactically well-formed.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHONE_PATTERN = /^\+?[0-9][0-9 ()\-.]{2,31}$/;
// bcrypt only looks at the first 72 bytes; reject longer passwords rather than
// silently ignoring the rest of them (Auth ICD Table 5-3).
const MAX_PASSWORD_BYTES = 72;
// AUTH-EXT-02 / AUTH-EXT-07: a longer one-time token is ONE_TIME_TOKEN_INVALID.
const MAX_ONE_TIME_TOKEN_LENGTH = 512;

interface StringRule {
  /** Default true. */
  required?: boolean;
  /** Allow JSON null (the field comes back as null). */
  nullable?: boolean;
  /** Default true: surrounding whitespace is removed before the length checks. */
  trim?: boolean;
  /** Default 1. */
  minLength?: number;
  maxLength: number;
  pattern?: RegExp;
  patternMessage?: string;
}

/**
 * Checks a JSON body field by field, collecting every problem so the client
 * gets them all at once in `details.fields`.
 */
class BodyValidator {
  readonly body: Record<string, unknown>;
  readonly errors: Record<string, string> = {};

  constructor(body: unknown) {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new ApiError('VALIDATION_ERROR', 'The request body must be a JSON object.');
    }
    this.body = body as Record<string, unknown>;
  }

  has(field: string): boolean {
    return this.body[field] !== undefined;
  }

  string(field: string, rule: StringRule & { required: false; nullable: true }): string | null | undefined;
  string(field: string, rule: StringRule & { required: false }): string | undefined;
  string(field: string, rule: StringRule & { nullable: true }): string | null;
  string(field: string, rule: StringRule): string;
  string(field: string, rule: StringRule): string | null | undefined {
    const { required = true, nullable = false, trim = true, minLength = 1, maxLength } = rule;
    const raw = this.body[field];
    if (raw === undefined) {
      if (required) this.errors[field] = 'is required';
      return undefined;
    }
    if (raw === null) {
      if (!nullable) this.errors[field] = 'must not be null';
      return null;
    }
    if (typeof raw !== 'string') {
      this.errors[field] = 'must be a string';
      return undefined;
    }
    const value = trim ? raw.trim() : raw;
    if (value.length < minLength) this.errors[field] = minLength === 1 ? 'must not be empty' : `must be at least ${minLength} characters`;
    else if (value.length > maxLength) this.errors[field] = `must be at most ${maxLength} characters`;
    else if (rule.pattern && !rule.pattern.test(value)) this.errors[field] = rule.patternMessage ?? 'has an invalid format';
    return value;
  }

  /**
   * A required string taken as is (no trimming or length rules): missing or
   * not a string is a VALIDATION_ERROR, any string is returned for the caller
   * to judge (e.g. a refresh token, which is TOKEN_INVALID if malformed).
   */
  rawString(field: string): string {
    const raw = this.body[field];
    if (raw === undefined) this.errors[field] = 'is required';
    else if (typeof raw !== 'string') this.errors[field] = 'must be a string';
    return raw as string;
  }

  email(field = 'email'): string {
    const value = this.string(field, { maxLength: 254, pattern: EMAIL_PATTERN, patternMessage: 'must be a valid email address' });
    return value?.toLowerCase();
  }

  optionalBoolean(field: string): boolean | undefined {
    const raw = this.body[field];
    if (raw === undefined) return undefined;
    if (typeof raw !== 'boolean') this.errors[field] = 'must be a boolean';
    return raw === true;
  }

  /** Records a problem found by a check outside this class. */
  fail(field: string, message: string): void {
    this.errors[field] ??= message;
  }

  /** Throws VALIDATION_ERROR if any field failed. */
  check(): void {
    if (Object.keys(this.errors).length > 0) throw validationFailed(this.errors);
  }
}

// --- Password policy ----------------------------------------------------------

// FR-1.4: password policy -- minimum length, mixed character types, and no
// email local part or display name.
/**
 * The Auth ICD Table 5-3 password complexity policy. Returns every rule the password breaks;
 * empty means it's acceptable.
 */
export function passwordPolicyViolations(password: string, email: string, displayName: string): string[] {
  const problems: string[] = [];
  if (password.length < 8) problems.push('must be at least 8 characters');
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) problems.push(`must be at most ${MAX_PASSWORD_BYTES} bytes`);
  if (!/[A-Z]/.test(password)) problems.push('must contain an uppercase letter');
  if (!/[a-z]/.test(password)) problems.push('must contain a lowercase letter');
  if (!/[0-9]/.test(password)) problems.push('must contain a numeral');
  if (!/[^A-Za-z0-9]/.test(password)) problems.push('must contain a symbol');

  const lower = password.toLowerCase();
  const localPart = email.split('@')[0]?.toLowerCase() ?? '';
  if (localPart && lower.includes(localPart)) problems.push('must not contain your email address');
  const name = displayName.trim().toLowerCase();
  if (name && lower.includes(name)) problems.push('must not contain your display name');
  return problems;
}

function checkPassword(v: BodyValidator, field: string, password: string | undefined, email: string, displayName: string): void {
  if (password === undefined || v.errors[field]) return;
  const problems = passwordPolicyViolations(password, email, displayName);
  if (problems.length > 0) v.fail(field, problems.join('; '));
}

/**
 * FR-1.4 for a password whose owner is known only after the body has been
 * read (AUTH-EXT-07): throws VALIDATION_ERROR on `field` if the policy fails.
 */
export function assertPasswordPolicy(field: string, password: string, email: string, displayName: string): void {
  const problems = passwordPolicyViolations(password, email, displayName);
  if (problems.length > 0) throw validationFailed({ [field]: problems.join('; ') });
}

// --- Body readers, one per request schema --------------------------------------

export interface RegistrationInput {
  email: string;
  displayName: string;
  password: string;
}

/** AUTH-EXT-01 RegisterRequest. FR-1.2 email format, FR-1.4 password policy. */
export function readRegistration(body: unknown): RegistrationInput {
  const v = new BodyValidator(body);
  const email = v.email();
  const displayName = v.string('displayName', { maxLength: 100 });
  const password = v.string('password', { trim: false, maxLength: 256 });
  checkPassword(v, 'password', password, email ?? '', displayName ?? '');
  v.check();
  return { email, displayName, password };
}

export interface LoginInput {
  email: string;
  password: string;
}

/** AUTH-EXT-03 LoginRequest. The email is not format-checked, only lower-cased. */
export function readLogin(body: unknown): LoginInput {
  const v = new BodyValidator(body);
  const email = v.string('email', { maxLength: 254 })?.toLowerCase();
  const password = v.string('password', { trim: false, maxLength: 256 });
  v.check();
  return { email, password };
}

/**
 * AUTH-EXT-04 / AUTH-EXT-05: `refreshToken` missing or not a string is 400
 * VALIDATION_ERROR; any string is returned (an unusable one is TOKEN_INVALID
 * later).
 */
export function readRefreshToken(body: unknown): string {
  const v = new BodyValidator(body);
  const refreshToken = v.rawString('refreshToken');
  v.check();
  return refreshToken;
}

/** AUTH-EXT-06 PasswordResetRequest: a well-formed email. */
export function readEmail(body: unknown): string {
  const v = new BodyValidator(body);
  const email = v.email();
  v.check();
  return email;
}

/**
 * The single-use token of AUTH-EXT-02 / AUTH-EXT-07. A missing body, a
 * missing or non-string token, an empty one, or one longer than 512
 * characters is 400 ONE_TIME_TOKEN_INVALID (Auth ICD §4.1), never
 * VALIDATION_ERROR.
 */
export function readOneTimeToken(body: unknown): string {
  const token = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>).token : undefined;
  if (typeof token !== 'string' || token.length > MAX_ONE_TIME_TOKEN_LENGTH) throw oneTimeTokenInvalid();
  // Surrounding whitespace (e.g. from copying the link) is ignored.
  const trimmed = token.trim();
  if (trimmed.length === 0) throw oneTimeTokenInvalid();
  return trimmed;
}

/**
 * AUTH-EXT-07 `newPassword` (present and a string; the FR-1.4 policy is
 * checked once the account is known, see assertPasswordPolicy).
 */
export function readNewPassword(body: unknown): string {
  const v = new BodyValidator(body);
  const newPassword = v.string('newPassword', { trim: false, maxLength: 256 });
  v.check();
  return newPassword;
}

export interface ProfileUpdateInput {
  displayName: string | undefined;
  /** Whether the body names contactPhone at all (null clears it). */
  hasContactPhone: boolean;
  contactPhone: string | null | undefined;
}

/** AUTH-EXT-09 ProfileUpdateRequest. FR-1.15: name and contact details. */
export function readProfileUpdate(body: unknown): ProfileUpdateInput {
  const v = new BodyValidator(body);
  const displayName = v.string('displayName', { required: false, maxLength: 100 });
  const contactPhone = v.string('contactPhone', {
    required: false,
    nullable: true,
    maxLength: 32,
    pattern: PHONE_PATTERN,
    patternMessage: 'must be a phone number (digits, spaces, and + ( ) - .)',
  });
  v.check();
  return { displayName, hasContactPhone: v.has('contactPhone'), contactPhone };
}

export interface AddressInput {
  line1: string | undefined;
  /** "" is stored as null, so "no second line" has a single representation. */
  line2: string | null;
  /** Whether the body names line2 at all (an update leaves it alone otherwise). */
  hasLine2: boolean;
  city: string | undefined;
  region: string | undefined;
  postalCode: string | undefined;
  /** Upper-cased ISO 3166-1 alpha-2 code. */
  country: string | undefined;
  isDefault: boolean | undefined;
}

// FR-4.3 (in part): required address fields present and well-formed; the
// country is an assigned ISO 3166-1 alpha-2 code and the postal code matches
// that country's format (Auth ICD Table 5-5).
/**
 * Validates an AddressCreateRequest (no `existing`: all required fields) or
 * an AddressUpdateRequest (`existing`: the stored address, which supplies
 * the country or postal code the update leaves out, so the merged pair is
 * what gets checked).
 */
export function readAddress(body: unknown, existing?: { country: string; postal_code: string }): AddressInput {
  const v = new BodyValidator(body);
  const required = !existing;
  const address = {
    line1: v.string('line1', { required, maxLength: 200 }),
    line2: v.string('line2', { required: false, nullable: true, minLength: 0, maxLength: 200 }),
    city: v.string('city', { required, maxLength: 100 }),
    region: v.string('region', { required, maxLength: 100 }),
    postalCode: v.string('postalCode', { required, maxLength: 20 }),
    // Accepted in either case, stored upper-case.
    country: v.string('country', { required, maxLength: 100 })?.toUpperCase(),
    isDefault: v.optionalBoolean('isDefault'),
    hasLine2: v.has('line2'),
  };
  if (address.country !== undefined && !v.errors.country && !isCountryCode(address.country)) {
    v.fail('country', 'must be an ISO 3166-1 alpha-2 code');
  }
  const country = address.country ?? existing?.country;
  const postalCode = address.postalCode ?? existing?.postal_code;
  if (
    (address.country !== undefined || address.postalCode !== undefined) &&
    country !== undefined &&
    postalCode !== undefined &&
    !v.errors.country &&
    !v.errors.postalCode &&
    !isValidPostalCode(postalCode, country)
  ) {
    v.fail('postalCode', `is not a valid postal code for country ${country}`);
  }
  v.check();
  // Store "" as null, so "no second line" has a single representation.
  return { ...address, line2: address.line2 || null };
}

// --- Identifiers and body-parser errors -------------------------------------------

/** A saved-address id from the path; a malformed one is the uniform 403 (Auth ICD §7.2). */
export function requireAddressId(id: unknown): string {
  // Also keeps malformed ids away from Postgres, which would reject the cast.
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) throw forbidden();
  return id;
}

/** `id` if it is a UUID; otherwise throws `error()`. */
export function requireUuidOr(id: string, error: () => ApiError): string {
  if (!UUID_PATTERN.test(id)) throw error();
  return id;
}
