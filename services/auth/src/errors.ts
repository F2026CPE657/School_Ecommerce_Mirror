import { ApiError } from '@ecommerce/shared';

// The Auth Service's error responses (Auth Service ICD v1.2 §6, Table 6-1;
// docs/icd/auth-service.md). No SRS functional requirement of its own; the
// requirement each error serves is noted beside it.
//
// Errors are the shared ApiError (its HTTP status comes from the shared
// ERROR_STATUS map, which includes every Auth ICD Table 6-1 code) and are
// rendered by the shared errorHandler: the envelope, 400 VALIDATION_ERROR for an
// unreadable JSON body, 503 SERVICE_UNAVAILABLE when the database is
// unreachable (TC-INT-006), and a bare 500 INTERNAL_ERROR for anything else, so
// no stack traces or database messages reach the client.

export const unauthorized = () => new ApiError('UNAUTHORIZED', 'A valid bearer access token is required.');
export const tokenInvalid = () => new ApiError('TOKEN_INVALID', 'The token is invalid or has been revoked.');
export const tokenExpired = () => new ApiError('TOKEN_EXPIRED', 'The token has expired or has already been used.');
// Single-use email tokens (FR-1.6, FR-1.18).
export const oneTimeTokenInvalid = () =>
  new ApiError('ONE_TIME_TOKEN_INVALID', 'The token is invalid or has been revoked.');
export const oneTimeTokenExpired = () =>
  new ApiError('ONE_TIME_TOKEN_EXPIRED', 'The token has expired or has already been used.');
// Auth ICD §7.2: one response for a malformed, missing, or non-owned address.
export const forbidden = () => new ApiError('FORBIDDEN', 'You do not have access to this resource.');
// FR-1.6: the profile endpoints are unavailable until the email is verified.
export const emailNotVerified = () =>
  new ApiError('EMAIL_NOT_VERIFIED', 'Verify your email address to access your profile.');
// FR-1.12, FR-1.13: one response whichever of email/password was wrong.
export const invalidCredentials = () => new ApiError('INVALID_CREDENTIALS', 'Invalid email or password.');
// FR-1.14: account or source IP locked out.
export const accountLocked = () => new ApiError('ACCOUNT_LOCKED', 'Too many failed login attempts. Try again later.');
// FR-1.3: email already registered.
export const emailAlreadyExists = () => new ApiError('EMAIL_ALREADY_EXISTS', 'An account with that email already exists.');
/** 400 VALIDATION_ERROR listing every failed field in `details.fields`. */
export const validationFailed = (fields: Record<string, string>) =>
  new ApiError('VALIDATION_ERROR', 'One or more fields are invalid.', { fields });
