// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CheckoutRequestError } from '../src/checkout-api.ts';
import type { CheckoutApi, CheckoutSummary, OrderConfirmation, SavedAddress } from '../src/checkout-api.ts';
import { CheckoutPage } from '../src/CheckoutPage.tsx';
import { OrdersPage } from '../src/OrdersPage.tsx';
import type { PaymentSdk } from '../src/payment-sdk.ts';

afterEach(cleanup);

const ADDRESS = {
  line1: '12 Orchard Lane',
  line2: null,
  city: 'Springfield',
  region: 'IL',
  postalCode: '62704',
  country: 'US',
};
const ITEMS = [{ productId: 'p1', name: 'Sharp Cheddar Cheese', quantity: 2, unitPrice: '4.99', lineTotal: '9.98' }];
const TOTALS = { subtotal: '9.98', tax: '0.80', shippingFee: '5.00', total: '15.78', currency: 'USD' };

const SUMMARY: CheckoutSummary = {
  checkoutId: 'c1',
  summaryVersion: 'sv_1',
  items: ITEMS,
  shippingAddress: ADDRESS,
  paymentMethod: { method: 'CARD', brand: 'VISA', last4: '4242' },
  expiresAt: '2026-11-03T12:00:00Z',
  ...TOTALS,
};

const ORDER: OrderConfirmation = {
  orderId: '44444444-4444-4444-8444-444444444444',
  status: 'PLACED',
  createdAt: '2026-11-03T12:00:00Z',
  items: ITEMS,
  shippingAddress: ADDRESS,
  payment: { method: 'CARD', brand: 'VISA', last4: '4242', status: 'AUTHORIZED' },
  confirmationEmailQueued: true,
  accountCreationOffer: { offered: true, email: 'guest@example.com' },
  ...TOTALS,
};

function fakeApi(overrides: Partial<CheckoutApi> = {}): CheckoutApi {
  return {
    savedAddresses: vi.fn(async () => []),
    submitAddress: vi.fn(async () => undefined),
    paymentMethods: vi.fn(async () => [
      { method: 'CARD' as const, displayName: 'Credit or debit card' },
      { method: 'DIGITAL_WALLET' as const, displayName: 'Digital wallet' },
    ]),
    selectPayment: vi.fn(async () => SUMMARY.paymentMethod),
    summary: vi.fn(async () => SUMMARY),
    confirm: vi.fn(async () => ORDER),
    listOrders: vi.fn(async () => ({ orders: [], page: 1, pageSize: 10, totalItems: 0, totalPages: 0 })),
    getOrder: vi.fn(async () => ({
      ...ORDER,
      statusHistory: [{ status: 'PLACED' as const, changedAt: ORDER.createdAt }],
    })),
    ...overrides,
  };
}

const sdk: PaymentSdk = {
  tokenizeCard: vi.fn(async () => 'tok_visa_test'),
  walletToken: vi.fn(async () => 'tok_wallet_test'),
};

function renderCheckout(api: CheckoutApi, { signedInEmail }: { signedInEmail?: string } = {}) {
  const handlers = {
    onBackToCart: vi.fn(),
    onOrderPlaced: vi.fn(),
    onCreateAccount: vi.fn(),
    onViewOrders: vi.fn(),
    onShop: vi.fn(),
  };
  render(<CheckoutPage api={api} sdk={sdk} signedInEmail={signedInEmail} {...handlers} />);
  return handlers;
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }));
}

function fillGuestAddress() {
  type('Email for your receipt', 'guest@example.com');
  type('Address', ADDRESS.line1);
  type('City', ADDRESS.city);
  type('State / province', ADDRESS.region);
  type('Postal code', ADDRESS.postalCode);
}

async function toPayment() {
  fillGuestAddress();
  click('Continue to payment');
  await screen.findByRole('heading', { name: 'How would you like to pay?' });
}

async function toReview() {
  await toPayment();
  fireEvent.click(screen.getByRole('radio', { name: 'Digital wallet' }));
  click('Continue with digital wallet');
  await screen.findByRole('heading', { name: 'Review your order' });
}

describe('guest checkout', () => {
  it('goes address -> payment -> review -> confirmation', async () => {
    const api = fakeApi();
    const handlers = renderCheckout(api);

    await toPayment();
    expect(api.submitAddress).toHaveBeenCalledWith({ address: ADDRESS }, 'guest@example.com');

    type('Card number', '4242 4242 4242 4242');
    type('Expiry (MM/YY)', '12/30');
    type('Security code', '123');
    type('Name on card', 'Ada');
    click('Continue to review');

    expect(await screen.findByRole('heading', { name: 'Review your order' })).toBeTruthy();
    expect(api.selectPayment).toHaveBeenCalledWith('CARD', 'tok_visa_test');
    expect(screen.getByText('Visa ending 4242')).toBeTruthy();
    expect(screen.getByText('12 Orchard Lane, Springfield, IL 62704, US')).toBeTruthy();

    click('Place order · $15.78');

    expect(await screen.findByRole('heading', { name: 'Thank you! Your order is placed.' })).toBeTruthy();
    expect(handlers.onOrderPlaced).toHaveBeenCalledWith(ORDER);
    click('Create an account');
    expect(handlers.onCreateAccount).toHaveBeenCalledWith('guest@example.com');
  });

  it('warns on every step not to enter real details', async () => {
    renderCheckout(fakeApi());
    const warning = () => screen.getByRole('note', { name: 'School project notice' });

    expect(warning().textContent).toContain('This is a school project, not a real store.');
    await toPayment();
    expect(warning().textContent).toContain("Don't enter real personal information");
    fireEvent.click(screen.getByRole('radio', { name: 'Digital wallet' }));
    click('Continue with digital wallet');
    await screen.findByRole('heading', { name: 'Review your order' });
    expect(warning()).toBeTruthy();
  });

  it('checks the address before sending it', async () => {
    const api = fakeApi();
    renderCheckout(api);

    fillGuestAddress();
    type('Postal code', '1234');
    type('Email for your receipt', 'not-an-email');
    click('Continue to payment');

    expect(screen.getByText('Enter a valid postal code, e.g. 62704.')).toBeTruthy();
    expect(screen.getByText('Enter a valid email address.')).toBeTruthy();
    expect(api.submitAddress).not.toHaveBeenCalled();
  });

  it("shows the service's field error beside the field", async () => {
    const message = 'address.region must be at most 100 characters.';
    const api = fakeApi({
      submitAddress: vi.fn(async () => {
        throw new CheckoutRequestError(400, 'VALIDATION_ERROR', message, { field: 'address.region' });
      }),
    });
    renderCheckout(api);

    fillGuestAddress();
    click('Continue to payment');

    expect(await screen.findAllByText(message)).toHaveLength(2); // banner and field
    expect(screen.getByLabelText('State / province').getAttribute('aria-invalid')).toBe('true');
  });

  it('offers the way back to the cart when it is empty', async () => {
    const api = fakeApi({
      submitAddress: vi.fn(async () => {
        throw new CheckoutRequestError(409, 'CART_EMPTY', 'Your cart is empty.');
      }),
    });
    const handlers = renderCheckout(api);

    fillGuestAddress();
    click('Continue to payment');

    await screen.findByText(/Your cart is empty/);
    click('Review your cart');
    expect(handlers.onBackToCart).toHaveBeenCalled();
  });
});

describe('payment', () => {
  it("shows the card's problems without calling the service", async () => {
    const api = fakeApi();
    const failing: PaymentSdk = {
      ...sdk,
      tokenizeCard: async () => {
        const { CardError } = await import('../src/payment-sdk.ts');
        throw new CardError({ number: 'Enter a valid card number.' });
      },
    };
    render(
      <CheckoutPage
        api={api}
        sdk={failing}
        signedInEmail={undefined}
        onBackToCart={vi.fn()}
        onOrderPlaced={vi.fn()}
        onCreateAccount={vi.fn()}
        onViewOrders={vi.fn()}
        onShop={vi.fn()}
      />,
    );
    await toPayment();

    click('Continue to review');
    expect(await screen.findByText('Enter a valid card number.')).toBeTruthy();
    expect(api.selectPayment).not.toHaveBeenCalled();
  });

  it('fills in a test card from the list', async () => {
    renderCheckout(fakeApi());
    await toPayment();

    click('5454 5454 5454 5454');
    expect((screen.getByLabelText('Card number') as HTMLInputElement).value).toBe('5454 5454 5454 5454');
  });
});

describe('placing the order', () => {
  it('goes back to payment when the card is declined', async () => {
    const api = fakeApi({
      confirm: vi.fn(async () => {
        throw new CheckoutRequestError(402, 'PAYMENT_DECLINED', 'Your payment was declined: insufficient funds.');
      }),
    });
    renderCheckout(api);
    await toReview();

    click(/Place order/);

    expect((await screen.findByRole('alert')).textContent).toMatch(/insufficient funds/);
    // The payment step loads its methods before showing its heading.
    expect(await screen.findByRole('heading', { name: 'How would you like to pay?' })).toBeTruthy();
  });

  it('reuses the Idempotency-Key when retrying after a failure', async () => {
    let attempts = 0;
    const api = fakeApi({
      confirm: vi.fn(async () => {
        if (++attempts === 1) throw new CheckoutRequestError(0, undefined, "Couldn't reach the server.");
        return ORDER;
      }),
    });
    renderCheckout(api);
    await toReview();

    click(/Place order/);
    await screen.findByRole('alert');
    click(/Place order/);
    await screen.findByRole('heading', { name: /order is placed/ });

    const [first, second] = vi.mocked(api.confirm).mock.calls;
    expect(first![1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(second![1]).toBe(first![1]);
  });

  it('reloads the summary when it is stale, with a new key', async () => {
    let version = 1;
    const api = fakeApi({
      summary: vi.fn(async () => ({ ...SUMMARY, summaryVersion: `sv_${version}` })),
      confirm: vi.fn(async (v: string) => {
        if (v === 'sv_1') {
          version = 2;
          throw new CheckoutRequestError(409, 'SUMMARY_STALE', 'Your order changed since you reviewed it.');
        }
        return ORDER;
      }),
    });
    renderCheckout(api);
    await toReview();

    click(/Place order/);
    expect(await screen.findByText(/Your order changed/)).toBeTruthy();
    await waitFor(() => expect(api.summary).toHaveBeenCalledTimes(2));
    click(/Place order/);
    await screen.findByRole('heading', { name: /order is placed/ });

    const [first, second] = vi.mocked(api.confirm).mock.calls;
    expect(second![0]).toBe('sv_2');
    expect(second![1]).not.toBe(first![1]);
  });

  it('goes to the step the service says is missing', async () => {
    const api = fakeApi({
      summary: vi.fn(async () => {
        throw new CheckoutRequestError(
          409,
          'CHECKOUT_STEP_OUT_OF_ORDER',
          'Please complete the earlier checkout steps first.',
          {
            requiredStep: 'ADDRESS',
          },
        );
      }),
    });
    renderCheckout(api);
    await toPayment();
    fireEvent.click(screen.getByRole('radio', { name: 'Digital wallet' }));
    click('Continue with digital wallet');

    expect(await screen.findByRole('heading', { name: 'Where should we deliver?' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/earlier checkout steps/);
  });
});

describe('signed-in checkout', () => {
  const SAVED: SavedAddress[] = [
    { ...ADDRESS, id: 'a2', line1: '9 Elm St', isDefault: false },
    { ...ADDRESS, id: 'a1', isDefault: true },
  ];

  it('picks the default saved address and asks for no email', async () => {
    const api = fakeApi({ savedAddresses: vi.fn(async () => SAVED) });
    renderCheckout(api, { signedInEmail: 'ada@example.com' });

    const preferred = (await screen.findByRole('radio', { name: /12 Orchard Lane/ })) as HTMLInputElement;
    expect(preferred.checked).toBe(true);
    expect(screen.queryByLabelText('Email for your receipt')).toBeNull();

    click('Continue to payment');
    await waitFor(() => expect(api.submitAddress).toHaveBeenCalledWith({ savedAddressId: 'a1' }, undefined));
  });

  it('offers the order history instead of an account', async () => {
    const api = fakeApi({ confirm: vi.fn(async () => ({ ...ORDER, accountCreationOffer: null })) });
    const handlers = renderCheckout(api, { signedInEmail: 'ada@example.com' });
    await toPaymentSignedIn();
    click('Continue with digital wallet');
    await screen.findByRole('heading', { name: 'Review your order' });
    click(/Place order/);

    await screen.findByRole('heading', { name: /order is placed/ });
    expect(screen.queryByRole('button', { name: 'Create an account' })).toBeNull();
    click('View your orders');
    expect(handlers.onViewOrders).toHaveBeenCalled();
  });

  async function toPaymentSignedIn() {
    type('Address', ADDRESS.line1);
    type('City', ADDRESS.city);
    type('State / province', ADDRESS.region);
    type('Postal code', ADDRESS.postalCode);
    click('Continue to payment');
    await screen.findByRole('heading', { name: 'How would you like to pay?' });
    fireEvent.click(screen.getByRole('radio', { name: 'Digital wallet' }));
  }
});

describe('order history', () => {
  it('lists orders and opens one with its history', async () => {
    const api = fakeApi({
      listOrders: vi.fn(async () => ({
        orders: [
          {
            orderId: ORDER.orderId,
            status: 'SHIPPED' as const,
            total: '15.78',
            currency: 'USD',
            itemCount: 2,
            createdAt: ORDER.createdAt,
          },
        ],
        page: 1,
        pageSize: 10,
        totalItems: 1,
        totalPages: 1,
      })),
    });
    render(<OrdersPage api={api} onShop={vi.fn()} />);

    fireEvent.click(await screen.findByRole('button', { name: /\$15\.78, Shipped/ }));

    expect(await screen.findByRole('heading', { name: 'History' })).toBeTruthy();
    expect(api.getOrder).toHaveBeenCalledWith(ORDER.orderId);
    expect(screen.getByText('Sharp Cheddar Cheese')).toBeTruthy();
  });

  it('says when there are no orders', async () => {
    render(<OrdersPage api={fakeApi()} onShop={vi.fn()} />);
    expect(await screen.findByText("You haven't placed any orders yet.")).toBeTruthy();
  });
});
