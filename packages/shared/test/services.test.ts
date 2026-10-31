import { describe, expect, it } from 'vitest';

import { INTERNAL_CALLERS, serviceUrl } from '../src/services.ts';

describe('serviceUrl', () => {
  it("defaults to the service's dev-container port", () => {
    expect(serviceUrl('cart', {})).toBe('http://localhost:3003');
  });

  it('reads the service’s environment variable, without a trailing slash', () => {
    expect(serviceUrl('product-search', { PRODUCT_SEARCH_URL: 'http://product-search:3000/' })).toBe(
      'http://product-search:3000',
    );
  });

  it('treats an empty variable as unset', () => {
    expect(serviceUrl('auth', { AUTH_URL: '' })).toBe('http://localhost:3001');
  });
});

describe('INTERNAL_CALLERS', () => {
  // The service-to-service trust graph from the ICDs. Widening it is a
  // security decision, so it should show up as a failing test.
  it('allows only the calls the ICDs define', () => {
    expect(INTERNAL_CALLERS).toEqual({
      auth: ['checkout'],
      'product-search': ['cart'],
      cart: ['checkout'],
    });
  });
});
