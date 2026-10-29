// Query- and path-parameter validation shared by the public routes
// (products.ts, categories.ts): Product Search ICD v1.2 §8.3. An invalid
// query parameter is 400 VALIDATION_ERROR naming the parameter; a malformed
// path identifier is treated as unknown (404) by the caller. No SRS functional
// requirement of its own (SRS v1.2 §3.6.3 input validation).

import type { Request } from 'express';

import { ApiError } from '@ecommerce/shared';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTEGER = /^\d+$/;

/** True when `value` is a well-formed UUID (the ICD §4.1.1 identifier format). */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/** 400 VALIDATION_ERROR with details.parameter naming the offending parameter. */
export function invalid(parameter: string, message: string): ApiError {
  return new ApiError('VALIDATION_ERROR', message, { parameter });
}

/** A single-valued string parameter; empty counts as absent. */
export function optionalString(raw: Request['query'], name: string): string | undefined {
  const value = raw[name];
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string') throw invalid(name, `${name} must be given at most once`);
  return value;
}

/**
 * A non-negative integer parameter. A value too large to be an exact
 * JavaScript integer (above 2^53 - 1) is rejected like a non-integer, so the
 * response can echo it exactly.
 */
export function optionalInteger(raw: Request['query'], name: string): number | undefined {
  const value = optionalString(raw, name);
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!INTEGER.test(value) || !Number.isSafeInteger(n)) throw invalid(name, `${name} must be an integer`);
  return n;
}
