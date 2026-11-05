/**
 * The page's calls to the Checkout/Order Service, through the gateway under
 * /api (Checkout ICD v1.2 CHK-EXT-01..07, docs/openapi/checkout-order-service.yaml),
 * plus the signed-in user's saved addresses from the Auth Service
 * (AUTH-EXT-10). FR-3.7, FR-3.8, FR-4.1–FR-4.12, FR-1.20.
 *
 * Checkout acts on the same cart as the cart page, so it sends the same
 * credentials (client.ts).
 */

import { AuthRequestError } from './auth-api.ts';
import { sendAsShopper, uuidV4 } from './client.ts';
import type { ErrorBody, ShopperCredentials } from './client.ts';

export type CountryCode = string;

/** A shipping address as sent and shown (OpenAPI AddressInput / ShippingAddress). */
export interface Address {
  line1: string;
  line2: string | null;
  city: string;
  region: string;
  postalCode: string;
  country: CountryCode;
}

/** A saved address (Auth OpenAPI Address). */
export interface SavedAddress extends Address {
  id: string;
  isDefault: boolean;
}

export type AddressChoice = { savedAddressId: string } | { address: Address };

export type PaymentMethodCode = 'CARD' | 'DIGITAL_WALLET';

export interface PaymentMethodOption {
  method: PaymentMethodCode;
  displayName: string;
}

/** How the chosen payment shows: never the card number (OpenAPI PaymentMethodDisplay). */
export interface PaymentDisplay {
  method: PaymentMethodCode;
  brand: string | null;
  last4: string | null;
}

export interface OrderLine {
  productId: string;
  name: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
}

export interface Totals {
  subtotal: string;
  tax: string;
  shippingFee: string;
  total: string;
  currency: string;
}

/** CHK-EXT-04: what the customer reviews before placing the order. */
export interface CheckoutSummary extends Totals {
  checkoutId: string;
  summaryVersion: string;
  items: OrderLine[];
  shippingAddress: Address;
  paymentMethod: PaymentDisplay;
  expiresAt: string;
}

export type OrderStatus = 'PLACED' | 'PROCESSING' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED';

export interface Order extends Totals {
  orderId: string;
  status: OrderStatus;
  createdAt: string;
  items: OrderLine[];
  shippingAddress: Address;
  payment: PaymentDisplay & { status: 'AUTHORIZED' | 'VOIDED' };
}

/** CHK-EXT-05's answer. */
export interface OrderConfirmation extends Order {
  confirmationEmailQueued: boolean;
  /** Guest checkout only (FR-3.8). */
  accountCreationOffer: { offered: true; email: string } | null;
}

/** CHK-EXT-07's answer. */
export interface OrderDetail extends Order {
  statusHistory: { status: OrderStatus; changedAt: string }[];
}

export interface OrderListEntry {
  orderId: string;
  status: OrderStatus;
  total: string;
  currency: string;
  itemCount: number;
  createdAt: string;
}

export interface OrderList {
  orders: OrderListEntry[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

/** What the checkout and order pages need from the backend; tests pass a fake. */
export interface CheckoutApi {
  /** The signed-in user's saved addresses, default first. */
  savedAddresses(): Promise<SavedAddress[]>;
  /** Step 1 (CHK-EXT-01). `contactEmail` is for guests only. */
  submitAddress(choice: AddressChoice, contactEmail?: string): Promise<void>;
  paymentMethods(): Promise<PaymentMethodOption[]>;
  /** Step 2 (CHK-EXT-03), with the token from the payment provider's SDK. */
  selectPayment(method: PaymentMethodCode, paymentToken: string): Promise<PaymentDisplay>;
  /** Step 3 (CHK-EXT-04). */
  summary(): Promise<CheckoutSummary>;
  /** Places the order (CHK-EXT-05). Send the same `idempotencyKey` again to retry safely. */
  confirm(summaryVersion: string, idempotencyKey: string): Promise<OrderConfirmation>;
  listOrders(page: number): Promise<OrderList>;
  getOrder(orderId: string): Promise<OrderDetail>;
}

export type CheckoutStep = 'ADDRESS' | 'PAYMENT' | 'REVIEW';

/** A failed checkout call, with what the page needs to recover from it. */
export class CheckoutRequestError extends AuthRequestError {
  readonly details: Record<string, unknown>;

  constructor(status: number, code: string | undefined, message: string, details: Record<string, unknown> = {}) {
    // A VALIDATION_ERROR names one field (details.field, e.g. "address.postalCode").
    const field = typeof details.field === 'string' ? details.field : undefined;
    super(status, code, message, field ? { [field]: message } : {});
    this.name = 'CheckoutRequestError';
    this.details = details;
  }

  /** CHECKOUT_STEP_OUT_OF_ORDER: the step to go back to. */
  get requiredStep(): CheckoutStep | undefined {
    const step = this.details.requiredStep;
    return step === 'ADDRESS' || step === 'PAYMENT' || step === 'REVIEW' ? step : undefined;
  }
}

export function httpCheckoutApi(creds: ShopperCredentials): CheckoutApi {
  async function call<T>(
    method: string,
    path: string,
    options: { body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<T> {
    let res;
    try {
      res = await sendAsShopper(creds, method, path, options);
    } catch {
      throw new CheckoutRequestError(0, undefined, "Couldn't reach the server. Check your connection and try again.");
    }
    if (!res.ok) throw toError(res.status, res.error, res.signedIn);
    return res.body as T;
  }

  return {
    async savedAddresses() {
      const { addresses } = await call<{ addresses: SavedAddress[] }>('GET', '/auth/addresses');
      return addresses;
    },
    async submitAddress(choice, contactEmail) {
      await call('POST', '/checkout/address', { body: contactEmail ? { ...choice, contactEmail } : choice });
    },
    async paymentMethods() {
      const { paymentMethods } = await call<{ paymentMethods: PaymentMethodOption[] }>(
        'GET',
        '/checkout/payment-methods',
      );
      return paymentMethods;
    },
    async selectPayment(method, paymentToken) {
      const { paymentMethod } = await call<{ paymentMethod: PaymentDisplay }>('POST', '/checkout/payment-method', {
        body: { method, paymentToken },
      });
      return paymentMethod;
    },
    summary: () => call('GET', '/checkout/summary'),
    confirm: (summaryVersion, idempotencyKey) =>
      call('POST', '/checkout/confirm', { body: { summaryVersion }, headers: { 'Idempotency-Key': idempotencyKey } }),
    listOrders: (page) => call('GET', `/orders?page=${page}&pageSize=10`),
    getOrder: (orderId) => call('GET', `/orders/${encodeURIComponent(orderId)}`),
  };
}

/** A fresh Idempotency-Key for one attempt to place an order. */
export const newIdempotencyKey = uuidV4;

const DECLINE_MESSAGES: Record<string, string> = {
  INSUFFICIENT_FUNDS: 'Your payment was declined: insufficient funds. Try another payment method.',
  CARD_EXPIRED: 'Your payment was declined: the card has expired. Try another card.',
  DO_NOT_HONOR: 'Your payment was declined by your bank. Try another payment method.',
};

function toError(status: number, error: ErrorBody | undefined, signedIn: boolean): CheckoutRequestError {
  const code = error?.code;
  const details = error?.details ?? {};
  const decline = typeof details.declineCategory === 'string' ? details.declineCategory : 'OTHER';

  const messages: Record<string, string> = {
    PAYMENT_DECLINED: DECLINE_MESSAGES[decline] ?? 'Your payment was declined. Try another payment method.',
    PAYMENT_TOKEN_INVALID: "We couldn't use that payment method. Enter your details again.",
    PAYMENT_GATEWAY_UNAVAILABLE: "We couldn't reach the payment provider. You haven't been charged; try again shortly.",
    PAYMENT_GATEWAY_TIMEOUT: "The payment provider didn't answer in time. You haven't been charged; try again.",
    CART_EMPTY: 'Your cart is empty.',
    INSUFFICIENT_INVENTORY: 'Some items in your cart are no longer available in that quantity. Review your cart.',
    CART_ALREADY_CONVERTED: 'This cart has already been ordered.',
    SUMMARY_STALE: 'Your order changed since you reviewed it. Check the updated summary.',
    CHECKOUT_SESSION_EXPIRED: 'Your checkout timed out. Please enter your address again.',
    CHECKOUT_STEP_OUT_OF_ORDER: 'Please complete the earlier checkout steps first.',
    UNAUTHORIZED: signedIn ? 'Your session has expired. Sign in again.' : 'Add something to your cart first.',
    EMAIL_NOT_VERIFIED: 'Verify your email address to use saved addresses.',
    FORBIDDEN: "That order or address isn't available.",
    RATE_LIMITED: 'Too many requests. Wait a moment and try again.',
  };

  // A VALIDATION_ERROR's own message names the problem ("address.postalCode
  // is not a valid postal code for US."), so it is shown as is.
  let message = code ? messages[code] : undefined;
  if (!message && status >= 500) message = 'Checkout is having trouble right now. Try again shortly.';
  message ??= error?.message ?? `Request failed (HTTP ${status}).`;
  return new CheckoutRequestError(status, code, message, details);
}

// --- Address rules, checked as the customer types ------------------------------

/** Countries offered in the form. Any ISO code is accepted by the service. */
export const COUNTRIES: readonly { code: CountryCode; name: string }[] = [
  { code: 'US', name: 'United States' },
  { code: 'CA', name: 'Canada' },
  { code: 'GB', name: 'United Kingdom' },
];

/** The Checkout Service's postal-code formats (FR-4.3, validation.ts), so the form can warn early. */
const POSTAL_CODE_FORMATS: Readonly<Record<string, { pattern: RegExp; example: string }>> = {
  US: { pattern: /^\d{5}(-\d{4})?$/, example: '62704' },
  CA: { pattern: /^[A-Z]\d[A-Z] ?\d[A-Z]\d$/i, example: 'K1A 0B1' },
  GB: { pattern: /^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/i, example: 'SW1A 1AA' },
};

/** Every problem with an address, keyed like the service's details.field. Empty means OK. */
export function addressProblems(a: Address): Record<string, string> {
  const problems: Record<string, string> = {};
  const required = (key: keyof Address, label: string, max: number) => {
    const value = (a[key] ?? '').trim();
    if (!value) problems[`address.${key}`] = `${label} is required.`;
    else if (value.length > max) problems[`address.${key}`] = `${label} must be at most ${max} characters.`;
  };
  required('line1', 'Address', 200);
  if ((a.line2 ?? '').trim().length > 200) problems['address.line2'] = 'Must be at most 200 characters.';
  required('city', 'City', 100);
  required('region', 'State / province', 100);
  required('postalCode', 'Postal code', 20);
  const format = POSTAL_CODE_FORMATS[a.country];
  if (!problems['address.postalCode'] && format && !format.pattern.test(a.postalCode.trim())) {
    problems['address.postalCode'] = `Enter a valid postal code, e.g. ${format.example}.`;
  }
  if (!/^[A-Z]{2}$/.test(a.country)) problems['address.country'] = 'Choose a country.';
  return problems;
}

/** "12 Orchard Lane, Springfield, IL 62704, US" */
export function formatAddress(a: Address): string {
  return [a.line1, a.line2, a.city, `${a.region} ${a.postalCode}`, a.country].filter(Boolean).join(', ');
}

/** "Visa ending 4242", "Digital wallet". */
export function formatPayment(p: PaymentDisplay): string {
  if (p.method === 'DIGITAL_WALLET') return 'Digital wallet';
  const brand = p.brand ? p.brand.charAt(0) + p.brand.slice(1).toLowerCase() : 'Card';
  return p.last4 ? `${brand} ending ${p.last4}` : brand;
}

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  PLACED: 'Placed',
  PROCESSING: 'Processing',
  SHIPPED: 'Shipped',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};
