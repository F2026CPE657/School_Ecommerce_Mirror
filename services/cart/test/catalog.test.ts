import jwt from 'jsonwebtoken';
import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '@ecommerce/shared';

import { httpProductCatalog } from '../src/catalog.ts';
import { CHEDDAR, PRODUCT_ID } from './helpers.ts';

const SECRET = 'test-service-secret';

function fetchAnswering(response: Response | Error) {
  return vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
}

describe('httpProductCatalog (PCAT-INT-01)', () => {
  it('fetches the product from the Product Search Service', async () => {
    const fetchFn = fetchAnswering(Response.json({ ...CHEDDAR, extra: 'ignored' }));

    const product = await httpProductCatalog('http://search:3000', SECRET, fetchFn).getProduct(PRODUCT_ID);

    expect(product).toEqual(CHEDDAR);
    expect(fetchFn).toHaveBeenCalledWith(`http://search:3000/internal/products/${PRODUCT_ID}`, expect.anything());
  });

  it("identifies itself with a service token signed with Cart's secret", async () => {
    const fetchFn = fetchAnswering(Response.json(CHEDDAR));

    await httpProductCatalog('http://search:3000', SECRET, fetchFn).getProduct(PRODUCT_ID);

    const init = (fetchFn.mock.calls[0] as unknown[] | undefined)?.[1] as RequestInit;
    const token = new Headers(init.headers).get('X-Service-Token') ?? '';
    expect((jwt.verify(token, SECRET) as jwt.JwtPayload).sub).toBe('cart');
  });

  it('sends no token when no secret is configured', async () => {
    const fetchFn = fetchAnswering(Response.json(CHEDDAR));

    await httpProductCatalog('http://search:3000', undefined, fetchFn).getProduct(PRODUCT_ID);

    const init = (fetchFn.mock.calls[0] as unknown[] | undefined)?.[1] as RequestInit;
    expect(new Headers(init.headers).has('X-Service-Token')).toBe(false);
  });

  it('returns null for a product that does not exist', async () => {
    const fetchFn = fetchAnswering(new Response('', { status: 404 }));

    expect(await httpProductCatalog('http://search:3000', SECRET, fetchFn).getProduct(PRODUCT_ID)).toBeNull();
  });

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
