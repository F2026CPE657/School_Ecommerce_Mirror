import jwt from 'jsonwebtoken';
import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '@ecommerce/shared';

import { httpProductCatalog } from '../src/catalog.ts';
import { CHEDDAR, PRODUCT_ID } from './helpers.ts';

// Cart's PCAT-INT-01 client to the Product Search Service. Covers STP v1.1
// §13.5 TC-INT-009 (partial) (docs/stp.md §13.5).

const SECRET = 'test-service-secret';

function fetchAnswering(response: Response | Error) {
  return vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
}

describe('httpProductCatalog (PCAT-INT-01)', () => {
  // Fetches the product via PCAT-INT-01. Not an STP v1.1 test case.
  it('fetches the product from the Product Search Service', async () => {
    const fetchFn = fetchAnswering(Response.json({ ...CHEDDAR, extra: 'ignored' }));

    const product = await httpProductCatalog('http://search:3000', SECRET, fetchFn).getProduct(PRODUCT_ID);

    expect(product).toEqual(CHEDDAR);
    expect(fetchFn).toHaveBeenCalledWith(`http://search:3000/internal/products/${PRODUCT_ID}`, expect.anything());
  });

  // Sends a service token signed with Cart's secret. Not an STP v1.1 test case.
  it("identifies itself with a service token signed with Cart's secret", async () => {
    const fetchFn = fetchAnswering(Response.json(CHEDDAR));

    await httpProductCatalog('http://search:3000', SECRET, fetchFn).getProduct(PRODUCT_ID);

    const init = (fetchFn.mock.calls[0] as unknown[] | undefined)?.[1] as RequestInit;
    const token = (init.headers as Record<string, string>).Authorization?.replace(/^Bearer /, '') ?? '';
    expect((jwt.verify(token, SECRET) as jwt.JwtPayload).sub).toBe('cart');
  });

  // Sends no token when no secret is configured. Not an STP v1.1 test case.
  it('sends no token when no secret is configured', async () => {
    const fetchFn = fetchAnswering(Response.json(CHEDDAR));

    await httpProductCatalog('http://search:3000', undefined, fetchFn).getProduct(PRODUCT_ID);

    const init = (fetchFn.mock.calls[0] as unknown[] | undefined)?.[1] as RequestInit;
    expect(init.headers).toEqual({});
  });

  // Maps a 404 to null. Not an STP v1.1 test case.
  it('returns null for a product that does not exist', async () => {
    const fetchFn = fetchAnswering(new Response('', { status: 404 }));

    expect(await httpProductCatalog('http://search:3000', SECRET, fetchFn).getProduct(PRODUCT_ID)).toBeNull();
  });

  // STP TC-INT-009 (SRS §3.6.1): Verify that when the Product Search Service is
  // unreachable, dependent requests return 502 DEPENDENCY_UNAVAILABLE (partial:
  // client maps unreachable, 5xx, 401 and invalid responses to 502)
  it.each([
    ['is unreachable', new TypeError('fetch failed')],
    ['answers 500', new Response('', { status: 500 })],
    ['rejects our service token', new Response('', { status: 401 })],
    ['answers with something that is not a product', Response.json({ id: PRODUCT_ID })],
    ['answers with something that is not JSON', new Response('<html>')],
  ])('throws 502 DEPENDENCY_UNAVAILABLE when the service %s', async (_what, response) => {
    const catalog = httpProductCatalog('http://search:3000', SECRET, fetchAnswering(response));

    const err = await catalog.getProduct(PRODUCT_ID).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 502, code: 'DEPENDENCY_UNAVAILABLE' });
  });
});
