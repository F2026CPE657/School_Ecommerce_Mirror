import { describe, expect, it } from 'vitest';

import { DEFAULT_GUEST_CART_TTL_SECONDS, parseGuestCartTtlSeconds } from '../src/config.ts';

// GUEST_CART_TTL_SECONDS parsing (SRS v1.2 FR-3.6; Cart ICD v1.2 §4). Not an
// STP v1.1 test case; the TTL's effect is covered by TC-CART-012 in
// carts.test.ts.

describe('parseGuestCartTtlSeconds', () => {
  it('defaults to 86,400 seconds when unset or empty', () => {
    expect(DEFAULT_GUEST_CART_TTL_SECONDS).toBe(86_400);
    expect(parseGuestCartTtlSeconds(undefined)).toBe(86_400);
    expect(parseGuestCartTtlSeconds('')).toBe(86_400);
  });

  it('accepts a positive whole number of seconds', () => {
    expect(parseGuestCartTtlSeconds('3600')).toBe(3_600);
    expect(parseGuestCartTtlSeconds(' 1 ')).toBe(1);
  });

  it.each(['0', '-5', '1.5', '1e3', 'one day', '2147483648'])('rejects %j', (value) => {
    expect(() => parseGuestCartTtlSeconds(value)).toThrow(/GUEST_CART_TTL_SECONDS/);
  });
});
