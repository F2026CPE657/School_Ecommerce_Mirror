import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '@ecommerce/shared';

import { httpProductCatalog } from '../src/catalog.ts';
import { CHEDDAR, PRODUCT_ID } from './helpers.ts';

// Cart's PCAT-INT-01 client to the Product Search Service. Covers STP v1.1
// §13.5 TC-INT-009 (partial) (docs/stp.md §13.5).

const KEY = 'test-internal-key';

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

    const product = await httpProductCatalog('http://search:3000', KEY, fetchFn).getProduct(PRODUCT_ID);

    expect(product).toEqual(CHEDDAR);
    expect(fetchFn).toHaveBeenCalledWith(`http://search:3000/internal/products/${PRODUCT_ID}`, expect.anything());
  });

  // STP TC-INT-008 (SRS §3.1.4, §3.6.3): Verify ... PCAT-INT-01 and CHK-INT-01
  // accept the X-Internal-Key header alone. (partial: Cart's PCAT-INT-01 call
  // sends X-Internal-Key and no customer credential)
  it('sends X-Internal-Key and no customer credential', async () => {
    const fetchFn = fetchAnswering(Response.json(CHEDDAR));

    await httpProductCatalog('http://search:3000', KEY, fetchFn).getProduct(PRODUCT_ID);

    const init = (fetchFn.mock.calls[0] as unknown[] | undefined)?.[1] as RequestInit;
    expect(init.headers).toEqual({ 'X-Internal-Key': KEY });
  });

  // Maps a 404 to null. Not an STP v1.1 test case.
  it('returns null for a product that does not exist', async () => {
    const fetchFn = fetchAnswering(new Response('', { status: 404 }));

    expect(await httpProductCatalog('http://search:3000', KEY, fetchFn).getProduct(PRODUCT_ID)).toBeNull();
  });

  // STP TC-INT-009 (SRS §3.6.1): Verify that when the Product Search Service is
  // unreachable, dependent requests return 502 DEPENDENCY_UNAVAILABLE (partial:
  // client maps unreachable, 5xx, 401 and invalid responses to 502)
  it.each([
    ['is unreachable', new TypeError('fetch failed')],
    ['answers 500', new Response('', { status: 500 })],
    ['rejects our X-Internal-Key', new Response('', { status: 401 })],
    ['answers with something that is not a product', Response.json({ id: PRODUCT_ID })],
    ['answers with something that is not JSON', new Response('<html>')],
  ])('throws 502 DEPENDENCY_UNAVAILABLE when the service %s', async (_what, response) => {
    const catalog = httpProductCatalog('http://search:3000', KEY, fetchAnswering(response));

    const err = await catalog.getProduct(PRODUCT_ID).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 502, code: 'DEPENDENCY_UNAVAILABLE' });
  });
});
