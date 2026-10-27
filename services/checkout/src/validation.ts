import type { PaymentMethodCode } from './config.ts';
import { validationError } from './errors.ts';

// Server-side request validation (Checkout ICD v1.2 §9.4): every body, header, path
// parameter, and query parameter is validated against its §5.1 schema before
// any of it reaches a query (TC-SEC-005). Messages name the field but never
// echo its value, since a rejected body may hold payment data (§9.2).
// Implements SRS v1.2 (docs/srs.md) FR-4.2, FR-4.3, FR-4.4, FR-4.5, and
// §3.6.3 (server-side input validation; no raw card data accepted).
// Bare § and Table references here are to the Checkout/Order Service ICD v1.2
// (docs/icd/checkout-order-service.md), except the SRS § cited just above.

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A shipping address (Table 6-1 shippingAddress). `line2` is null when absent. */
export interface Address {
  line1: string;
  line2: string | null;
  city: string;
  region: string;
  postalCode: string;
  country: string;
}

/** CHK-EXT-01's request body. */
export type ShippingAddressRequest =
  | { kind: 'saved'; savedAddressId: string }
  | { kind: 'new'; address: Address; contactEmail: string | undefined };

/**
 * FR-4.3: postal-code formats per destination country ("format validated per
 * country", CHK-EXT-01). Countries not listed get a permissive alphanumeric
 * check.
 */
const POSTAL_CODE_FORMATS: Readonly<Record<string, RegExp>> = {
  US: /^\d{5}(-\d{4})?$/,
  CA: /^[A-Z]\d[A-Z] ?\d[A-Z]\d$/i,
  GB: /^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/i,
};
const ANY_POSTAL_CODE = /^[A-Za-z0-9][A-Za-z0-9 -]{1,9}$/;

/**
 * CHK-EXT-01 (FR-4.2, FR-4.4): exactly one of savedAddressId (registered users
 * only) or address, plus contactEmail for a guest. Both or neither is 400
 * VALIDATION_ERROR.
 */
export function parseShippingAddressRequest(body: unknown): ShippingAddressRequest {
  const obj = requireObject(body);
  const hasSaved = 'savedAddressId' in obj;
  const hasNew = 'address' in obj;
  if (hasSaved === hasNew) throw validationError('Provide exactly one of savedAddressId or address.');

  if (hasSaved) {
    rejectUnknownFields(obj, ['savedAddressId']);
    const id = obj.savedAddressId;
    if (typeof id !== 'string' || !UUID.test(id)) {
      throw validationError('savedAddressId must be a UUID.', 'savedAddressId');
    }
    return { kind: 'saved', savedAddressId: id };
  }

  rejectUnknownFields(obj, ['address', 'contactEmail']);
  const address = parseAddressInput(obj.address);
  let contactEmail: string | undefined;
  if (obj.contactEmail !== undefined) {
    contactEmail = parseEmail(obj.contactEmail, 'contactEmail');
  }
  return { kind: 'new', address, contactEmail };
}

/**
 * FR-4.3: every required address field is checked for presence and format
 * with regular expressions before the step is accepted: line1 1-200 chars,
 * line2 0-200, city and region 1-100, postalCode in the country's format, and
 * country an ISO 3166-1 alpha-2 code (TC-CHK-005).
 */
export function parseAddressInput(value: unknown): Address {
  const obj = requireObject(value, 'address');
  rejectUnknownFields(obj, ['line1', 'line2', 'city', 'region', 'postalCode', 'country'], 'address.');

  const line1 = requiredText(obj.line1, 'address.line1', 200);
  const line2 = obj.line2 === undefined || obj.line2 === null ? null : optionalText(obj.line2, 'address.line2', 200);
  const city = requiredText(obj.city, 'address.city', 100);
  const region = requiredText(obj.region, 'address.region', 100);
  const country = requiredText(obj.country, 'address.country', 2);
  if (!/^[A-Z]{2}$/.test(country)) {
    throw validationError('address.country must be an ISO 3166-1 alpha-2 code, e.g. "US".', 'address.country');
  }
  const postalCode = requiredText(obj.postalCode, 'address.postalCode', 20);
  if (!(POSTAL_CODE_FORMATS[country] ?? ANY_POSTAL_CODE).test(postalCode)) {
    throw validationError(`address.postalCode is not a valid postal code for ${country}.`, 'address.postalCode');
  }
  return { line1, line2, city, region, postalCode, country };
}

/**
 * CHK-EXT-03 (FR-4.5): method must be one of the values CHK-EXT-02 returns,
 * and the only other field allowed is the gateway's opaque paymentToken. A
 * body with raw card fields (e.g. cardNumber, pan, cvv) is rejected with 400,
 * without logging it (§9.2, TC-SEC-004).
 */
export function parsePaymentMethodSelection(
  body: unknown,
  enabled: readonly PaymentMethodCode[],
): { method: PaymentMethodCode; paymentToken: string } {
  const obj = requireObject(body);
  rejectUnknownFields(obj, ['method', 'paymentToken']);
  const method = obj.method;
  if (typeof method !== 'string' || !(enabled as readonly string[]).includes(method)) {
    throw validationError(`method must be one of: ${enabled.join(', ')}.`, 'method');
  }
  const paymentToken = obj.paymentToken;
  if (typeof paymentToken !== 'string' || paymentToken.length === 0) {
    throw validationError('paymentToken is required.', 'paymentToken');
  }
  return { method: method as PaymentMethodCode, paymentToken };
}

/** CHK-EXT-05's request body: the summaryVersion from the most recent CHK-EXT-04. */
export function parseConfirmOrderRequest(body: unknown): { summaryVersion: string } {
  const obj = requireObject(body);
  rejectUnknownFields(obj, ['summaryVersion']);
  const summaryVersion = obj.summaryVersion;
  if (typeof summaryVersion !== 'string' || summaryVersion.length === 0) {
    throw validationError('summaryVersion is required.', 'summaryVersion');
  }
  return { summaryVersion };
}

/** §5.1.1, §9.6: CHK-EXT-05 requires an Idempotency-Key header that is a UUID v4. */
export function parseIdempotencyKey(header: string | undefined): string {
  if (header === undefined || !UUID_V4.test(header)) {
    throw validationError('Idempotency-Key header must be a UUID v4.', 'Idempotency-Key');
  }
  return header.toLowerCase();
}

/** CHK-EXT-07/08: 400 VALIDATION_ERROR if orderId is not a well-formed UUID. */
export function parseOrderId(value: string): string {
  if (!UUID.test(value)) throw validationError('orderId must be a UUID.', 'orderId');
  return value.toLowerCase();
}

/** `value` as an integer query parameter in [min, max], or `fallback` when absent. */
export function parseIntQuery(value: unknown, field: string, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw validationError(`${field} must be an integer from ${min} to ${max}.`, field);
  }
  return Number(value);
}

export function parseEmail(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length > 254 || !EMAIL.test(value)) {
    throw validationError(`${field} must be a valid email address.`, field);
  }
  return value;
}

function requireObject(value: unknown, field?: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw validationError(field ? `${field} must be an object.` : 'Request body must be a JSON object.', field);
  }
  return value as Record<string, unknown>;
}

/** Rejects fields the §5.1 request schemas don't define. */
function rejectUnknownFields(obj: Record<string, unknown>, allowed: string[], prefix = ''): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw validationError(`Unexpected field ${prefix}${key}.`, `${prefix}${key}`);
  }
}

function requiredText(value: unknown, field: string, maxLength: number): string {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    throw validationError(`${field} is required.`, field);
  }
  return optionalText(value, field, maxLength);
}

function optionalText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string') throw validationError(`${field} must be a string.`, field);
  const trimmed = value.trim();
  if (trimmed.length > maxLength) throw validationError(`${field} must be at most ${maxLength} characters.`, field);
  return trimmed;
}
