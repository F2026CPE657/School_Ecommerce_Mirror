import { describe, expect, it, vi } from 'vitest';

import {
  addressProblems,
  CheckoutRequestError,
  formatAddress,
  formatPayment,
  httpCheckoutApi,
} from '../src/checkout-api.ts';
import type { TokenStore } from '../src/client.ts';
import { cardProblems, stubPaymentSdk } from '../src/payment-sdk.ts';

const ADDRESS = {
  line1: '12 Orchard Lane',
  line2: null,
  city: 'Springfield',
  region: 'IL',
  postalCode: '62704',
  country: 'US',
};

function tokens(value?: string): TokenStore {
  return { get: () => value, set: (t) => void (value = t) };
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

type Call = [string, RequestInit];

function api(response: Response | (() => Response), { bearer, guest }: { bearer?: string; guest?: string } = {}) {
  const fetchFn = vi.fn(async () => (typeof response === 'function' ? response() : response.clone()));
  return {
    fetchFn,
    calls: () => fetchFn.mock.calls as unknown as Call[],
    client: httpCheckoutApi({ accessToken: () => bearer, tokens: tokens(guest), fetch: fetchFn }),
  };
}

describe('httpCheckoutApi', () => {
  it('submits a guest address with the cart token and contact email', async () => {
    const { client, calls } = api(json(200, { checkoutId: 'c', step: 'ADDRESS_COMPLETE' }), { guest: 'guest-1' });

    await client.submitAddress({ address: ADDRESS }, 'guest@example.com');
    const [url, init] = calls()[0]!;
    expect(url).toBe('/api/checkout/address');
    expect(init.headers).toMatchObject({ 'X-Cart-Session-Token': 'guest-1' });
    expect(JSON.parse(init.body as string)).toEqual({ address: ADDRESS, contactEmail: 'guest@example.com' });
  });

  it("doesn't send a contact email for a signed-in user's saved address", async () => {
    const { client, calls } = api(json(200, {}), { bearer: 'acc' });

    await client.submitAddress({ savedAddressId: 'a1' });
    expect(calls()[0]![1].body).toBe(JSON.stringify({ savedAddressId: 'a1' }));
    expect(calls()[0]![1].headers).toMatchObject({ Authorization: 'Bearer acc' });
  });

  it('places the order with the Idempotency-Key header', async () => {
    const { client, calls } = api(json(201, { orderId: 'o1' }));

    expect(await client.confirm('sv_1', 'key-1')).toEqual({ orderId: 'o1' });
    const [url, init] = calls()[0]!;
    expect(url).toBe('/api/checkout/confirm');
    expect(init.headers).toMatchObject({ 'Idempotency-Key': 'key-1' });
    expect(init.body).toBe(JSON.stringify({ summaryVersion: 'sv_1' }));
  });

  it('reads payment methods, saved addresses and orders', async () => {
    const methods = api(json(200, { paymentMethods: [{ method: 'CARD', displayName: 'Card', tokenization: 'X' }] }));
    expect(await methods.client.paymentMethods()).toEqual([{ method: 'CARD', displayName: 'Card', tokenization: 'X' }]);

    const saved = api(json(200, { addresses: [{ ...ADDRESS, id: 'a1', isDefault: true }] }));
    expect(await saved.client.savedAddresses()).toHaveLength(1);
    expect(saved.calls()[0]![0]).toBe('/api/auth/addresses');

    const orders = api(json(200, { orders: [], page: 2, pageSize: 10, totalItems: 0, totalPages: 0 }));
    await orders.client.listOrders(2);
    expect(orders.calls()[0]![0]).toBe('/api/orders?page=2&pageSize=10');
  });

  it('says which step to go back to', async () => {
    const { client } = api(
      json(409, { error: { code: 'CHECKOUT_STEP_OUT_OF_ORDER', message: 'x', details: { requiredStep: 'PAYMENT' } } }),
    );

    const err = (await client.summary().catch((e: unknown) => e)) as CheckoutRequestError;
    expect(err).toBeInstanceOf(CheckoutRequestError);
    expect(err.requiredStep).toBe('PAYMENT');
  });

  it('puts a validation error on its field, with the service wording', async () => {
    const message = 'address.postalCode is not a valid postal code for US.';
    const { client } = api(
      json(400, { error: { code: 'VALIDATION_ERROR', message, details: { field: 'address.postalCode' } } }),
    );

    const err = (await client
      .submitAddress({ address: ADDRESS }, 'g@x.io')
      .catch((e: unknown) => e)) as CheckoutRequestError;
    expect(err.message).toBe(message);
    expect(err.fields).toEqual({ 'address.postalCode': message });
  });

  it('explains a decline by its category', async () => {
    const { client } = api(
      json(402, {
        error: { code: 'PAYMENT_DECLINED', message: 'x', details: { declineCategory: 'INSUFFICIENT_FUNDS' } },
      }),
    );

    await expect(client.confirm('sv', 'k')).rejects.toThrow(/insufficient funds/);
  });

  it('says checkout is unavailable on a 5xx, and unreachable on a network failure', async () => {
    await expect(api(new Response('x', { status: 502 })).client.summary()).rejects.toThrow(/having trouble/);
    const offline = httpCheckoutApi({
      accessToken: () => undefined,
      tokens: tokens(),
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(offline.summary()).rejects.toMatchObject({ status: 0 });
  });
});

describe('addressProblems', () => {
  it('accepts a complete US address', () => {
    expect(addressProblems(ADDRESS)).toEqual({});
  });

  it('names every missing field', () => {
    expect(Object.keys(addressProblems({ ...ADDRESS, line1: ' ', city: '', region: '', postalCode: '' }))).toEqual([
      'address.line1',
      'address.city',
      'address.region',
      'address.postalCode',
    ]);
  });

  it('checks the postal code for the country', () => {
    expect(addressProblems({ ...ADDRESS, postalCode: 'K1A 0B1' })).toHaveProperty(['address.postalCode']);
    expect(addressProblems({ ...ADDRESS, postalCode: 'K1A 0B1', country: 'CA' })).toEqual({});
    expect(addressProblems({ ...ADDRESS, postalCode: 'SW1A 1AA', country: 'GB' })).toEqual({});
  });
});

describe('formatting', () => {
  it('formats an address and a payment method', () => {
    expect(formatAddress(ADDRESS)).toBe('12 Orchard Lane, Springfield, IL 62704, US');
    expect(formatPayment({ method: 'CARD', brand: 'VISA', last4: '4242' })).toBe('Visa ending 4242');
    expect(formatPayment({ method: 'DIGITAL_WALLET', brand: null, last4: null })).toBe('Digital wallet');
  });
});

describe('stubPaymentSdk', () => {
  const now = new Date('2026-11-03');
  const card = { number: '4242 4242 4242 4242', expiry: '12/30', cvc: '123', name: 'Ada' };

  it('accepts a valid card', () => {
    expect(cardProblems(card, now)).toEqual({});
  });

  it('rejects a bad number, a past expiry, a short code and no name', () => {
    expect(cardProblems({ number: '4242 4242 4242 4241', expiry: '10/26', cvc: '1', name: ' ' }, now)).toEqual({
      number: 'Enter a valid card number.',
      expiry: 'This card has expired.',
      cvc: 'Enter the 3 or 4 digit security code.',
      name: 'Enter the name on the card.',
    });
    expect(cardProblems({ ...card, expiry: '13/30' }, now)).toEqual({ expiry: 'Enter the expiry date as MM/YY.' });
  });

  it('is good through the end of the expiry month', () => {
    expect(cardProblems({ ...card, expiry: '11/26' }, now)).toEqual({});
  });

  it('maps test cards to the tokens the stub gateway understands', async () => {
    expect(await stubPaymentSdk.tokenizeCard(card)).toMatch(/^tok_visa_/);
    expect(await stubPaymentSdk.tokenizeCard({ ...card, number: '4000000000009995' })).toMatch(
      /^tok_decline_insufficient_funds_/,
    );
    expect(await stubPaymentSdk.walletToken()).toMatch(/^tok_wallet_/);
  });

  it("puts the card's last 4 in the token, so the review shows the card entered", async () => {
    expect(await stubPaymentSdk.tokenizeCard(card)).toMatch(/^tok_visa_last4_4242_/);
    expect(await stubPaymentSdk.tokenizeCard({ ...card, number: '4000 0000 0000 9995' })).toMatch(
      /^tok_decline_insufficient_funds_last4_9995_/,
    );
    // Other valid numbers: a Mastercard range is a Mastercard, anything else a Visa.
    expect(await stubPaymentSdk.tokenizeCard({ ...card, number: '5105 1051 0510 5100' })).toMatch(/^tok_mastercard_last4_5100_/);
    expect(await stubPaymentSdk.tokenizeCard({ ...card, number: '4111 1111 1111 1111' })).toMatch(/^tok_visa_last4_1111_/);
  });

  it('rejects an invalid card with its field errors', async () => {
    await expect(stubPaymentSdk.tokenizeCard({ ...card, cvc: '' })).rejects.toMatchObject({
      fields: { cvc: 'Enter the 3 or 4 digit security code.' },
    });
  });
});
