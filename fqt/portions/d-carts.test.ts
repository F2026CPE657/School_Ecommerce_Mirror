import { createHash } from 'node:crypto';

import { beforeAll, describe, expect, it } from 'vitest';

import { SAMPLE, lit, namedProduct, setInventory, setPrice } from '../lib/catalog.ts';
import { customer } from '../lib/customers.ts';
import type { Customer } from '../lib/customers.ts';
import { api, expectError, expectStatus } from '../lib/http.ts';
import type { ApiResponse, Caller } from '../lib/http.ts';
import { currentEnv, psqlValue, scale, setEnv } from '../lib/kube.ts';
import { state, update } from '../lib/state.ts';

// Portion D: Customers Fill Carts (FQT plan Appendix A). Guests and customers
// build and change carts (CART-EXT-01 to 04); registered carts follow the
// customer; a guest cart merges into the customer's at login. For GUI steps the
// driver checks the server half; the tester checks the screen.

interface Line {
  id: string;
  productId: string;
  quantity: number;
  unitPriceSnapshot: string;
  lineTotal: string;
}

interface Cart {
  cartId: string;
  items: Line[];
  subtotal: string;
  merge?: { merged: true; adjustedProductIds: string[] };
}

const UNKNOWN_PRODUCT = '00000000-0000-4000-b000-0000000000ff';
const UNKNOWN_LINE = '00000000-0000-4000-8000-000000000000';

const cents = (price: string) => Math.round(Number(price) * 100);
const money = (c: number) => (c / 100).toFixed(2);

async function getCart(caller: Caller): Promise<Cart> {
  const res = await api<Cart>('GET', '/cart', { as: caller });
  expectStatus(res, 200);
  return res.body;
}

function add(caller: Caller, productId: string, quantity: number): Promise<ApiResponse<Cart>> {
  return api<Cart>('POST', '/cart/items', { as: caller, body: { productId, quantity } });
}

function setQuantity(caller: Caller, itemId: string, quantity: number): Promise<ApiResponse<Cart>> {
  return api<Cart>('PATCH', `/cart/items/${itemId}`, { as: caller, body: { quantity } });
}

function lineFor(cart: Cart, productId: string): Line | undefined {
  return cart.items.find((l) => l.productId === productId);
}

/** Line totals are quantity × snapshot, and the subtotal is their sum. */
function expectTotalsConsistent(cart: Cart): void {
  for (const line of cart.items) expect(line.lineTotal).toBe(money(line.quantity * cents(line.unitPriceSnapshot)));
  expect(cart.subtotal).toBe(money(cart.items.reduce((sum, l) => sum + cents(l.lineTotal), 0)));
}

/** Removes every line from the caller's cart, so a re-run starts clean. */
async function emptyCart(caller: Caller): Promise<void> {
  for (const line of (await getCart(caller)).items) {
    expectStatus(await api('DELETE', `/cart/items/${line.id}`, { as: caller }), 200);
  }
}

async function catalogPrice(productId: string): Promise<string> {
  const res = await api('GET', `/products/${productId}`);
  expectStatus(res, 200);
  return res.body.price as string;
}

/** A new guest with these lines; returns the guest's cart token. */
async function guestWith(lines: [string, number][]): Promise<Caller> {
  let caller: Caller = {};
  for (const [productId, quantity] of lines) {
    const res = await add(caller, productId, quantity);
    expectStatus(res, 201);
    const token = res.headers.get('x-cart-session-token');
    if (token) caller = { cartToken: token };
  }
  if (!caller.cartToken) throw new Error('no X-Cart-Session-Token issued to the guest');
  return caller;
}

function cartStatus(cartToken: string): string | undefined {
  const hash = createHash('sha256').update(cartToken).digest('hex');
  return psqlValue(`SELECT status FROM cart.carts WHERE session_token_hash = ${lit(hash)};`);
}

describe('Portion D: Customers Fill Carts', () => {
  let c01: Customer;
  let apples: Line;
  let low: string;
  let qty: string;
  let pricey: string;

  beforeAll(async () => {
    // Controlled products (lib/catalog.ts), put back to their starting values.
    low = namedProduct('P-LOW', { price: '3.00', inventory: 1 }, { reset: true });
    namedProduct('P-RACE', { price: '2.00', inventory: 2 }, { reset: true });
    pricey = namedProduct('P-PRICE', { price: '4.00', inventory: 50 }, { reset: true });
    qty = namedProduct('P-QTY', { price: '1.50', inventory: 5 }, { reset: true });
    c01 = await customer('C-01');
    await emptyCart(c01);
  });

  // ------------------------------------------------------------ adding
  it('D-1  C-01 adds a product in quantity 2 → 201, line at the catalog price, correct totals', async () => {
    const price = await catalogPrice(SAMPLE.apples);
    const res = await add(c01, SAMPLE.apples, 2);
    expectStatus(res, 201);
    const line = lineFor(res.body, SAMPLE.apples)!;
    expect(line).toMatchObject({ quantity: 2, unitPriceSnapshot: price, lineTotal: money(2 * cents(price)) });
    expectTotalsConsistent(res.body);
  });

  it('D-2  C-01 adds the same product in quantity 1 → one line with quantity 3', async () => {
    const res = await add(c01, SAMPLE.apples, 1);
    expectStatus(res, 201);
    const lines = res.body.items.filter((l) => l.productId === SAMPLE.apples);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.quantity).toBe(3);
    apples = lines[0]!;
  });

  it('D-3  C-01 adds a product in quantity 0 → 400', async () => {
    expectError(await add(c01, SAMPLE.carrots, 0), 400, 'VALIDATION_ERROR');
  });

  it('D-4  C-01 adds an unknown product ID → 404 PRODUCT_NOT_FOUND', async () => {
    expectError(await add(c01, UNKNOWN_PRODUCT, 1), 404, 'PRODUCT_NOT_FOUND');
  });

  it('D-5  C-01 adds P-LOW (inventory 1) in quantity 2 → 409 INSUFFICIENT_INVENTORY, cart unchanged', async () => {
    const before = await getCart(c01);
    const res = await add(c01, low, 2);
    expectError(res, 409, 'INSUFFICIENT_INVENTORY');
    expect((res.body as unknown as { error: { details: { available: number } } }).error.details.available).toBe(1);
    expect((await getCart(c01)).items).toEqual(before.items);
  });

  // ------------------------------------------------------------ adjusting
  it("D-6  C-01 increases a line's quantity → quantity and totals updated", async () => {
    const res = await setQuantity(c01, apples.id, 5);
    expectStatus(res, 200);
    expect(lineFor(res.body, SAMPLE.apples)!.quantity).toBe(5);
    expectTotalsConsistent(res.body);
  });

  it("D-7  C-01 decreases a line's quantity → quantity and totals updated", async () => {
    const res = await setQuantity(c01, apples.id, 2);
    expectStatus(res, 200);
    expect(lineFor(res.body, SAMPLE.apples)!.quantity).toBe(2);
    expectTotalsConsistent(res.body);
  });

  let qtyLine: Line;
  it("D-8  C-01 sets a line's quantity equal to its inventory (P-QTY, 5) → accepted", async () => {
    expectStatus(await add(c01, qty, 1), 201);
    qtyLine = lineFor(await getCart(c01), qty)!;
    const res = await setQuantity(c01, qtyLine.id, 5);
    expectStatus(res, 200);
    expect(lineFor(res.body, qty)!.quantity).toBe(5);
  });

  it('D-9  C-01 sets that quantity to inventory + 1 → 409, quantity unchanged', async () => {
    expectError(await setQuantity(c01, qtyLine.id, 6), 409, 'INSUFFICIENT_INVENTORY');
    expect(lineFor(await getCart(c01), qty)!.quantity).toBe(5);
  });

  it('D-10 C-01 sets a quantity to 0 → 400, quantity unchanged', async () => {
    expectError(await setQuantity(c01, qtyLine.id, 0), 400, 'VALIDATION_ERROR');
    expect(lineFor(await getCart(c01), qty)!.quantity).toBe(5);
  });

  it('D-11 C-01 adds P-PRICE; its catalog price changes → the cart keeps the price it was added at', async () => {
    expectStatus(await add(c01, pricey, 1), 201);
    const before = await getCart(c01);
    setPrice(pricey, '9.99');
    expect(await catalogPrice(pricey)).toBe('9.99');
    const after = await getCart(c01);
    expect(lineFor(after, pricey)!.unitPriceSnapshot).toBe('4.00');
    expect(after.subtotal).toBe(before.subtotal);
  });

  it('D-12 C-01 removes a line (P-QTY, quantity 5) → 200 with the updated cart, line gone, subtotal updated', async () => {
    const before = await getCart(c01);
    const res = await api<Cart>('DELETE', `/cart/items/${qtyLine.id}`, { as: c01 });
    expectStatus(res, 200);
    expect(lineFor(res.body, qty)).toBeUndefined();
    expect(res.body.subtotal).toBe(money(cents(before.subtotal) - cents(qtyLine.unitPriceSnapshot) * 5));
    expectTotalsConsistent(res.body);
  });

  // ------------------------------------------------------------ ownership
  it("D-13 C-03 changes the quantity of one of C-01's lines → 403 FORBIDDEN, C-01's cart unchanged", async () => {
    const c03 = await customer('C-03');
    const before = await getCart(c01);
    expectError(await setQuantity(c03, apples.id, 1), 403, 'FORBIDDEN');
    expect((await getCart(c01)).items).toEqual(before.items);
  });

  it("D-14 C-03 removes one of C-01's lines → 403 FORBIDDEN, C-01's cart unchanged", async () => {
    const c03 = await customer('C-03');
    const before = await getCart(c01);
    expectError(await api('DELETE', `/cart/items/${apples.id}`, { as: c03 }), 403, 'FORBIDDEN');
    expect((await getCart(c01)).items).toEqual(before.items);
  });

  it('D-15 C-03 changes a nonexistent line ID → the same 403 as D-13', async () => {
    const c03 = await customer('C-03');
    const other = await setQuantity(c03, apples.id, 1);
    const missing = await setQuantity(c03, UNKNOWN_LINE, 1);
    expectError(missing, 403, 'FORBIDDEN');
    expect(missing.body).toEqual(other.body);
  });

  it('D-16 C-01 logs in on a second device and opens the cart → the identical cart', async () => {
    const first = await getCart(c01);
    const secondDevice = await customer('C-01');
    expect(await getCart(secondDevice)).toEqual(first);
  });

  // ------------------------------------------------------------ guest carts
  let g01: Caller;
  const g01Bodies: string[] = [];

  it('D-17 G-01, not logged in, adds a product → cart created, new X-Cart-Session-Token header', async () => {
    const res = await add({}, SAMPLE.bananas, 2);
    expectStatus(res, 201);
    const token = res.headers.get('x-cart-session-token');
    expect(token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    g01 = { cartToken: token! };
    g01Bodies.push(JSON.stringify(res.body));
    update((s) => {
      s.guests['G-01'] = token!;
    });
  });

  it('D-18 G-01 returns to the cart with the token, adds a second product → same cart, two lines', async () => {
    const before = await api<Cart>('GET', '/cart', { as: g01 });
    expectStatus(before, 200);
    expect(before.headers.get('x-cart-session-token')).toBeNull();
    const res = await add(g01, SAMPLE.cheddar, 1);
    expectStatus(res, 201);
    expect(res.body.cartId).toBe(before.body.cartId);
    expect(res.body.items.map((l) => l.productId)).toEqual([SAMPLE.bananas, SAMPLE.cheddar]);
    g01Bodies.push(JSON.stringify(before.body), JSON.stringify(res.body));
  });

  it("D-19 G-01's traffic → token only in headers, never in a URL or a body", () => {
    expect(g01Bodies.length).toBeGreaterThan(0);
    for (const body of g01Bodies) expect(body.includes(g01.cartToken!)).toBe(false);
    // The driver never puts it in a URL: cart routes take it only as a header.
    expect(state().guests['G-01']).toBe(g01.cartToken);
  });

  // ------------------------------------------------------------ merge at login
  let a: string;
  let b: string;
  let c: string;
  let g02: Caller;
  let merged: Cart;

  it("D-20 G-02 (A×3, B×1, C×2) logs in as C-02 (A×2), B now out of stock → cart A = 4, C = 2, no B", async () => {
    a = namedProduct('A', { price: '1.00', inventory: 10 }, { reset: true });
    b = namedProduct('B', { price: '2.00', inventory: 10 }, { reset: true });
    c = namedProduct('C', { price: '3.00', inventory: 10 }, { reset: true });
    setInventory(a, 4);
    const c02 = await customer('C-02');
    await emptyCart(c02);
    expectStatus(await add(c02, a, 2), 201);
    g02 = await guestWith([
      [a, 3],
      [b, 1],
      [c, 2],
    ]);
    setInventory(b, 0);

    const res = await api<Cart>('GET', '/cart', { as: { accessToken: c02.accessToken, cartToken: g02.cartToken } });
    expectStatus(res, 200);
    merged = res.body;
    expect(lineFor(merged, a)?.quantity).toBe(4);
    expect(lineFor(merged, c)?.quantity).toBe(2);
    expect(lineFor(merged, b)).toBeUndefined();
  });

  it('D-21 the merging response → merge.adjustedProductIds = [A, B]', () => {
    expect(merged.merge).toEqual({ merged: true, adjustedProductIds: [a, b] });
  });

  it("D-22 G-02's guest cart → status MERGED", () => {
    expect(cartStatus(g02.cartToken!)).toBe('MERGED');
  });

  it("D-23 C-02's cart request again with both tokens → no merge object, cart unchanged", async () => {
    const c02 = await customer('C-02');
    const again = await getCart({ accessToken: c02.accessToken, cartToken: g02.cartToken });
    expect(again.merge).toBeUndefined();
    expect(again.items).toEqual(merged.items);
  });

  let g03: Caller;
  let c05: Customer;

  it('D-24 Product Search stopped; G-03 logs in as C-05 → 502 DEPENDENCY_UNAVAILABLE, both carts unchanged', async () => {
    c05 = await customer('C-05');
    g03 = await guestWith([[SAMPLE.sourdough, 1]]);
    const c05Before = await getCart(c05);
    const g03Before = await getCart(g03);
    try {
      scale('product-search', 0);
      expectError(await api('GET', '/cart', { as: { accessToken: c05.accessToken, cartToken: g03.cartToken } }), 502, 'DEPENDENCY_UNAVAILABLE');
      expect((await getCart(c05)).items).toEqual(c05Before.items);
      expect((await getCart(g03)).items).toEqual(g03Before.items);
      expect(cartStatus(g03.cartToken!)).toBe('ACTIVE');
    } finally {
      scale('product-search', 1);
    }
  });

  it('D-25 Product Search restarted; C-05 reloads the cart → the guest cart is merged', async () => {
    scale('product-search', 1);
    const cart = await getCart({ accessToken: c05.accessToken, cartToken: g03.cartToken });
    expect(cart.merge?.merged).toBe(true);
    expect(lineFor(cart, SAMPLE.sourdough)?.quantity).toBeGreaterThanOrEqual(1);
    expect(cartStatus(g03.cartToken!)).toBe('MERGED');
  });

  // ------------------------------------------------------------ guest expiry
  it('D-26 GUEST_CART_TTL_SECONDS shortened; a guest cart left unused past it → EXPIRED', async () => {
    const original = currentEnv('cart').GUEST_CART_TTL_SECONDS ?? null;
    try {
      setEnv('cart', { GUEST_CART_TTL_SECONDS: '5' });
      const guest = await guestWith([[SAMPLE.carrots, 1]]);
      await new Promise((r) => setTimeout(r, 6_000));
      const res = await api<Cart>('GET', '/cart', { as: guest });
      expectStatus(res, 200);
      expect(res.body.items).toEqual([]);
      expect(res.headers.get('x-cart-session-token')).not.toBe(guest.cartToken);
      expect(cartStatus(guest.cartToken!)).toBe('EXPIRED');
    } finally {
      setEnv('cart', { GUEST_CART_TTL_SECONDS: original });
    }
  });

  it('D-27 cart request with an unrecognized guest token → a new, empty guest cart', async () => {
    const res = await api<Cart>('GET', '/cart', { as: { cartToken: 'not-a-real-cart-session-token-0123456789' } });
    expectStatus(res, 200);
    expect(res.body.items).toEqual([]);
    const issued = res.headers.get('x-cart-session-token');
    expect(issued).toBeTruthy();
    expect(issued).not.toBe('not-a-real-cart-session-token-0123456789');
  });

  it('D (end state) C-01, C-02, C-05, and G-01 have non-empty carts', async () => {
    expect((await getCart(await customer('C-01'))).items.length).toBeGreaterThan(0);
    expect((await getCart(await customer('C-02'))).items.length).toBeGreaterThan(0);
    expect((await getCart(await customer('C-05'))).items.length).toBeGreaterThan(0);
    expect((await getCart({ cartToken: state().guests['G-01'] })).items.length).toBeGreaterThan(0);
  });
});
