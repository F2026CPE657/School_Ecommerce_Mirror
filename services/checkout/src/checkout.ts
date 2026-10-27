// The checkout wizard routes (address, payment, summary, confirm).
// Implements SRS v1.2 (docs/srs.md) FR-4.1 to FR-4.13 and FR-4.16 (partial),
// FR-3.7 to FR-3.11 (guest checkout, cart conversion; FR-3.9 partial), and
// FR-1.19 (orders recorded against the user). FR-4.7 deviates: see confirm.
// "ICD", bare § references, and table numbers in this file mean the
// Checkout/Order Service ICD v1.2 (docs/icd/checkout-order-service.md);
// TC numbers are STP v1.1 (docs/stp.md).

import { createHash, randomUUID } from 'node:crypto';

import { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError } from '@ecommerce/shared';

import { clearCart, decrementInventory, findCart, getCartLines } from './carts.ts';
import type { CartLine } from './carts.ts';
import { PAYMENT_METHOD_NAMES } from './config.ts';
import type { CheckoutConfig } from './config.ts';
import { withTransaction } from './db.ts';
import type { TransactionalDb } from './db.ts';
import {
  cartAlreadyConverted,
  cartEmpty,
  stepOutOfOrder,
  unauthorized,
  validationError,
} from './errors.ts';
import { findStoredResponse, fingerprint, storeResponse } from './idempotency.ts';
import { identify } from './identity.ts';
import type { Identity, TokenConfig } from './identity.ts';
import type { AddressBook } from './integrations/address-book.ts';
import { validateAddress } from './integrations/address-validation.ts';
import type { AddressValidator } from './integrations/address-validation.ts';
import type { Notifier } from './integrations/notifier.ts';
import {
  PaymentDeclinedError,
  PaymentGatewayTimeoutError,
  PaymentGatewayUnavailableError,
  PaymentTokenInvalidError,
} from './integrations/payment-gateway.ts';
import type { PaymentGateway, PaymentMethodDetails } from './integrations/payment-gateway.ts';
import { computeTotals, lineTotal } from './money.ts';
import type { Totals } from './money.ts';
import { insertOrder, insertPayment } from './order-store.ts';
import type { LineItem, OrderBase } from './order-store.ts';
import { loadLiveSession, markConfirmed, saveAddressStep, savePaymentStep, saveReviewStep } from './sessions.ts';
import type { CheckoutSession } from './sessions.ts';
import {
  parseConfirmOrderRequest,
  parseIdempotencyKey,
  parsePaymentMethodSelection,
  parseShippingAddressRequest,
} from './validation.ts';
import type { Address } from './validation.ts';

export interface CheckoutDependencies {
  config: CheckoutConfig;
  tokens: TokenConfig;
  paymentGateway: PaymentGateway;
  addressValidator: AddressValidator;
  addressBook: AddressBook;
  notifier: Notifier;
}

/** ICD Table 6-2 (Order Representation), as returned by CHK-EXT-05. */
export interface OrderConfirmation extends OrderBase {
  confirmationEmailQueued: boolean;
  accountCreationOffer: { offered: boolean; email: string } | null;
}

/** ICD Table 6-1 (Checkout Session Representation), as returned by CHK-EXT-04. */
interface CheckoutSummary extends Totals {
  checkoutId: string;
  step: 'REVIEWED';
  summaryVersion: string;
  items: LineItem[];
  shippingAddress: Address;
  paymentMethod: PaymentMethodDetails;
  expiresAt: string;
}

/**
 * The checkout wizard, CHK-EXT-01 to CHK-EXT-05 (ICD v1.2 §5.1).
 *
 * FR-4.1: checkout is multi-step. ICD §4.2 enforces the order server-side
 * through a checkout session keyed to the acting cart: payment selection
 * needs a completed address step, the summary needs a completed payment
 * step, and confirmation needs a summary issued for the current state. An
 * out-of-order call returns 409 CHECKOUT_STEP_OUT_OF_ORDER with
 * details.requiredStep (TC-CHK-002).
 */
export function createCheckoutRouter(db: TransactionalDb, deps: CheckoutDependencies): Router {
  const { config, tokens, paymentGateway, addressValidator, addressBook, notifier } = deps;
  const router = Router();

  // ---------------------------------------------------------------------------
  // CHK-EXT-01  POST /checkout/address — Submit Shipping Address (Step 1)
  // Traces to: FR-3.7, FR-4.1, FR-4.2, FR-4.3, FR-4.4 (ICD v1.2 §5.1)
  //
  // Collects the shipping address for the acting cart (FR-4.2) and opens, or
  // updates, its checkout session (§4.2). A registered user may reference a
  // previously saved address (FR-4.4), resolved through AUTH-INT-01 (§5.4),
  // or supply a new one. A guest (FR-3.7) must supply a new address and a
  // contact email. Every required field is checked for presence and format
  // with regular expressions (FR-4.3).
  //
  // ICD v1.2 gaps, still following ICD v1.0:
  //  - The acting cart is read with SQL, not through CART-INT-01 (§5.3).
  //  - The address also goes to a stub address-validation service, and the
  //    response carries addressValidation. v1.2 withdrew both (§5.7).
  // ---------------------------------------------------------------------------
  router.post('/checkout/address', async (req: Request, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: true });
    const request = parseShippingAddressRequest(req.body);

    // FR-4.4: only registered users may use a saved address.
    // ICD v1.2 gap: CHK-EXT-01 lists "a guest supplied savedAddressId" as 400
    // VALIDATION_ERROR; this returns 401.
    if (request.kind === 'saved' && identity.kind === 'guest') throw unauthorized('Sign in to use a saved address.');

    // FR-3.7, FR-4.16: a guest must give a contact email, which receives the
    // order emails, because a guest order has no account. For a registered
    // user it is the access token's email claim (§4.3 step 3), so a supplied
    // contactEmail is ignored.
    let contactEmail: string | null;
    if (identity.kind === 'guest') {
      if (request.kind !== 'new' || !request.contactEmail) {
        throw validationError('contactEmail is required for guest checkout.', 'contactEmail');
      }
      contactEmail = request.contactEmail;
    } else {
      contactEmail = identity.email ?? null;
    }

    // CHK-EXT-01 409 CART_EMPTY: checkout cannot begin with an empty cart.
    const cart = await findCart(db, identity);
    if (cart.kind !== 'active' || (await getCartLines(db, cart.cartId)).length === 0) throw cartEmpty();

    // FR-4.4, AUTH-INT-01 (§5.4): fetch the saved address from the Auth
    // Service, forwarding the customer's access token so it can check that
    // they own it. FR-4.3: a new address has already passed the local format
    // checks in parseShippingAddressRequest.
    let entered: Address;
    if (request.kind === 'new') {
      entered = request.address;
    } else if (identity.kind === 'user') {
      entered = await addressBook.getSavedAddress(request.savedAddressId, identity.accessToken);
    } else {
      throw unauthorized('Sign in to use a saved address.');
    }

    // ICD v1.2 gap (§5.7, withdrawn): v1.2 has no external address
    // validation, no addressValidation field, and no 422
    // ADDRESS_UNDELIVERABLE. This still calls the ICD v1.0 stub validator.
    const validated = await validateAddress(addressValidator, entered, config.addressValidationTimeoutMs);
    if (validated.result === 'UNDELIVERABLE') {
      throw new ApiError(422, 'ADDRESS_UNDELIVERABLE', "We can't deliver to this address.");
    }

    // §4.2 Invalidation: a new address clears any payment selection and
    // summary (done in saveAddressStep).
    const session = await saveAddressStep(db, {
      cartId: cart.cartId,
      userId: identity.kind === 'user' ? identity.userId : null,
      address: validated.address,
      addressValidation: validated.result,
      contactEmail,
      ttlSeconds: config.sessionTtlSeconds,
    });
    res.json({
      checkoutId: session.id,
      step: session.step,
      nextStep: 'PAYMENT',
      shippingAddress: session.shippingAddress,
      addressValidation: session.addressValidation,
      ...(session.contactEmail ? { contactEmail: session.contactEmail } : {}),
      expiresAt: session.expiresAt.toISOString(),
    });
  });

  // ---------------------------------------------------------------------------
  // CHK-EXT-02  GET /checkout/payment-methods — List Available Payment Methods
  // Traces to: FR-4.5 (ICD v1.2 §5.1); TC-CHK-007, TC-CHK-008
  //
  // Returns the payment methods currently enabled for checkout, from which
  // the customer selects one at step 2 (FR-4.5). The list is driven by the
  // PAYMENT_METHODS_ENABLED environment variable, and tells the client which
  // Payment Gateway client-side SDK flow to use to get a payment token. Does
  // not require or alter a checkout session.
  // ---------------------------------------------------------------------------
  router.get('/checkout/payment-methods', async (req: Request, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: true });
    // CHK-EXT-02 401: no credential resolves an active cart.
    if (identity.kind === 'guest') await findCart(db, identity);

    res.json({
      paymentMethods: config.paymentMethodsEnabled.map((method) => ({
        method,
        displayName: PAYMENT_METHOD_NAMES[method],
        // §9.2: card details go straight into the gateway's SDK, which returns
        // a single-use token; they never reach FreshCart (TC-SEC-004).
        tokenization: 'GATEWAY_CLIENT_SDK',
      })),
    });
  });

  // ---------------------------------------------------------------------------
  // CHK-EXT-03  POST /checkout/payment-method — Select Payment Method (Step 2)
  // Traces to: FR-4.1, FR-4.5, FR-4.6 (ICD v1.2 §5.1); TC-CHK-009, TC-SEC-004
  //
  // Records the customer's selected payment method against the checkout
  // session. Only the opaque, single-use token from the Payment Gateway's
  // client-side SDK is accepted, so full card data never passes through or is
  // stored by FreshCart (§9.2). Raw card fields are rejected and never logged.
  // The adapter's describeToken (§5.6.1) supplies the display attributes
  // (brand, last four digits) shown in the summary. No funds are reserved at
  // this step; authorization happens only at confirmation (§4.3).
  //
  // ICD v1.2 gap: Table 6-1 says paymentMethod never contains an expiry date,
  // but this response still includes expiryMonth and expiryYear (ICD v1.0).
  // ---------------------------------------------------------------------------
  router.post('/checkout/payment-method', async (req: Request, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: true });
    const { method, paymentToken } = parsePaymentMethodSelection(req.body, config.paymentMethodsEnabled);

    // §4.2 Ordering: the address step must be complete first.
    const session = await activeSession(identity);
    if (!session) throw stepOutOfOrder('ADDRESS');

    // §5.6.1 describeToken: 422 PAYMENT_TOKEN_INVALID if the gateway reports
    // the token as unknown, expired, or used; 502 if it can't be reached.
    let details: PaymentMethodDetails;
    try {
      details = await paymentGateway.describeToken(paymentToken, method, AbortSignal.timeout(config.paymentGatewayTimeoutMs));
    } catch (err) {
      throw gatewayError(err);
    }

    // §4.2 Invalidation: a new payment selection clears any earlier summary.
    const updated = await savePaymentStep(db, session.id, details, paymentToken, config.sessionTtlSeconds);
    res.json({
      checkoutId: updated.id,
      step: updated.step,
      nextStep: 'REVIEW',
      paymentMethod: details,
      expiresAt: updated.expiresAt.toISOString(),
    });
  });

  // ---------------------------------------------------------------------------
  // CHK-EXT-04  GET /checkout/summary — Retrieve Order Summary for Review (Step 3)
  // Traces to: FR-4.1, FR-4.9 (ICD v1.2 §5.1); TC-CHK-014
  //
  // Returns the complete order summary the customer must review before
  // submitting (FR-4.9): items, quantities, unit prices, line totals,
  // subtotal, tax, shipping fee, and total, with the shipping address and a
  // masked payment method. Unit prices are the cart items' price snapshots.
  // Arithmetic follows Table 6-7. summaryVersion fingerprints everything shown
  // and must be echoed on confirmation. Sets the session to REVIEWED; reserves
  // no inventory or funds.
  //
  // ICD v1.2 gap: the cart is read with SQL, not through CART-INT-01 (§5.3).
  // ---------------------------------------------------------------------------
  router.get('/checkout/summary', async (req: Request, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: true });

    const cart = await findCart(db, identity);
    if (cart.kind !== 'active') throw cartEmpty();
    const session = await loadLiveSession(db, cart.cartId);
    // §4.2 Ordering: the summary needs a completed payment step.
    if (!session || session.step === 'CONFIRMED') throw stepOutOfOrder('ADDRESS');
    if (session.step === 'ADDRESS_COMPLETE' || !session.paymentMethod) throw stepOutOfOrder('PAYMENT');

    // CHK-EXT-04 409 CART_EMPTY: all items were removed after checkout began.
    const lines = await getCartLines(db, cart.cartId);
    if (lines.length === 0) throw cartEmpty();

    const summary = buildSummary(session, lines, config);
    const updated = await saveReviewStep(db, session.id, summary.summaryVersion, config.sessionTtlSeconds);
    res.json({ ...summary, expiresAt: updated.expiresAt.toISOString() });
  });

  // ---------------------------------------------------------------------------
  // CHK-EXT-05  POST /checkout/confirm — Confirm and Place Order
  // Traces to: FR-1.19, FR-3.7, FR-3.8, FR-3.9 (partial), FR-3.10, FR-3.11,
  //   FR-4.7 (deviates, see gaps), FR-4.8, FR-4.10, FR-4.11, FR-4.12, FR-4.13,
  //   FR-4.16 (partial) (ICD v1.2 §5.1, §4.3)
  //
  // Places the order the customer has just reviewed. Checks the session is
  // REVIEWED and the summaryVersion still matches. Then, in one transaction:
  // decrements inventory (FR-4.13), creates the persistent order with a
  // unique identifier (FR-4.10, FR-4.11), records the payment, and converts
  // and clears the cart (FR-3.10, FR-3.11). After commit it queues the
  // confirmation email (FR-4.16). The 201 body is the order confirmation
  // presented to the user (FR-4.12). For a guest checkout (FR-3.7) it also
  // carries the account-creation offer (FR-3.8). For every non-2xx response
  // nothing was persisted, inventory is unchanged, and the cart is still
  // ACTIVE (TC-DB-002, TC-INT-002).
  //
  // ICD v1.2 gaps, still following ICD v1.0:
  //  - §4.3 steps 1-2: v1.2 reads and re-validates the cart through
  //    CART-INT-01 (FR-3.9), then authorizes payment *before* the transaction
  //    opens (FR-4.7, SRS §3.4), so no network call is made while row locks
  //    are held. Here, authorization runs inside the transaction (see below),
  //    and availability (FR-3.9) is checked only by the inventory decrement.
  //  - FR-4.16 (partial): only the confirmation email is sent; there are no
  //    status-change emails.
  //  - §5.6.2: v1.2 sends the gateway a checkout attempt key (checkout
  //    session ID + Idempotency-Key). Here the order ID is sent.
  // ---------------------------------------------------------------------------
  router.post('/checkout/confirm', async (req: Request, res: Response) => {
    const idempotencyKey = parseIdempotencyKey(req.get('Idempotency-Key'));
    const identity = identify(req, tokens, { allowGuest: true });
    const body = parseConfirmOrderRequest(req.body);
    const fp = fingerprint(identity, body);

    // §9.6: a repeat with the same Idempotency-Key, body, and identity within
    // 24 hours returns the original 201 with Idempotent-Replayed: true and does
    // nothing else (TC-CHK-016). A different body or identity is 409
    // IDEMPOTENCY_KEY_REUSED.
    const stored = await findStoredResponse<OrderConfirmation>(db, idempotencyKey, fp);
    if (stored) {
      sendConfirmation(res, stored, identity, true);
      return;
    }

    // Set once the gateway has been asked to authorize, so a rollback after
    // that point can void the authorization (§4.3 step 4).
    let authorizationRef: string | undefined;
    let outcome: { replayed: OrderConfirmation } | { placed: OrderConfirmation; emailTo: string | null };
    try {
      outcome = await withTransaction(db, async (tx) => {
        // §4.3 step 3, §5.3: lock the originating cart row (SELECT ... FOR
        // UPDATE) and check it is still ACTIVE. Two confirmations of the same
        // cart run one after the other: the second sees CONVERTED and gets 409
        // CART_ALREADY_CONVERTED, or, with the same Idempotency-Key, the
        // first one's replayed result.
        const cart = await findCart(tx, identity, { forUpdate: true });
        if (cart.kind === 'converted') {
          // The same request may have just been placed by a concurrent retry.
          const replayed = await findStoredResponse<OrderConfirmation>(tx, idempotencyKey, fp);
          if (replayed) return { replayed };
          throw cartAlreadyConverted();
        }
        if (cart.kind === 'none') throw cartEmpty();

        // §4.2 Ordering: confirmation needs the REVIEWED step (409
        // requiredStep REVIEW); an expired session is 410.
        const session = await loadLiveSession(tx, cart.cartId, { forUpdate: true });
        if (!session || session.step !== 'REVIEWED' || !session.paymentMethod || !session.paymentToken) {
          throw stepOutOfOrder('REVIEW');
        }

        const lines = await getCartLines(tx, cart.cartId);
        if (lines.length === 0) throw cartEmpty();

        // FR-4.9, §4.3 step 1: the cart, address, payment selection, tax, and
        // shipping must still match the summaryVersion the customer reviewed;
        // otherwise 409 SUMMARY_STALE and they review again.
        const summary = buildSummary(session, lines, config);
        if (body.summaryVersion !== summary.summaryVersion || session.summaryVersion !== summary.summaryVersion) {
          throw new ApiError(409, 'SUMMARY_STALE', 'Your order changed since you reviewed it. Please review again.');
        }

        // FR-4.13, §5.5: decrement inventory for every line, in ascending
        // productId order, never below zero. If any line is short, 409
        // INSUFFICIENT_INVENTORY lists the productIds and everything rolls back
        // (TC-CART-015, TC-CHK-019). This runs before authorization, so in the
        // concurrent case of TC-CHK-020 the losing order is never authorized
        // and there is nothing to void.
        const short = await decrementInventory(tx, lines);
        if (short.length > 0) {
          throw new ApiError(409, 'INSUFFICIENT_INVENTORY', 'Some items are no longer available in the requested quantity.', {
            productIds: short,
          });
        }

        // FR-4.10, FR-4.11: create the persistent order record (status PLACED)
        // with a unique orderId. Each cart line's name and price snapshot are
        // copied into the order items and never change (SRS §3.4, TC-DB-004).
        // ICD v1.2 gap (§5.2): v1.2 keeps the address snapshot in its own
        // order_shipping_addresses table; here it is columns on orders.
        const orderId = randomUUID();
        const userId = identity.kind === 'user' ? identity.userId : null;
        const createdAt = await insertOrder(tx, {
          orderId,
          userId,
          cartId: cart.cartId,
          contactEmail: session.contactEmail,
          totals: summary,
          shippingAddress: session.shippingAddress,
          items: summary.items,
        });

        // FR-4.7, §5.6: authorize the order total through the Payment
        // Integration Adapter.
        // Deviation: FR-4.7, SRS §3.4, and §4.3 step 2 require authorization
        // before any order data is committed and before the transaction opens
        // (TC-CHK-010, TC-DB-007); this call is made inside it, after the
        // order insert, holding the row locks.
        authorizationRef = orderId;
        const { gatewayReference } = await paymentGateway.authorize(
          { paymentToken: session.paymentToken, amount: summary.total, currency: summary.currency, reference: orderId },
          AbortSignal.timeout(config.paymentGatewayTimeoutMs),
        );
        // Table 6-5: record the payment as AUTHORIZED.
        await insertPayment(tx, {
          orderId,
          gatewayReference,
          method: session.paymentMethod,
          amount: summary.total,
          currency: summary.currency,
        });

        // CART-INT-02, FR-3.10, FR-3.11 (§5.3): convert the cart and delete its
        // items in the same transaction, so no order exists without a cleared
        // cart and no cart is cleared without an order.
        await clearCart(tx, cart.cartId);
        // §4.3 step 3: mark the session CONFIRMED; §9.2: discard the token.
        await markConfirmed(tx, session.id);

        const emailTo = session.contactEmail;
        const confirmation: OrderConfirmation = {
          orderId,
          status: 'PLACED',
          createdAt: createdAt.toISOString(),
          items: summary.items,
          subtotal: summary.subtotal,
          tax: summary.tax,
          shippingFee: summary.shippingFee,
          total: summary.total,
          currency: summary.currency,
          shippingAddress: session.shippingAddress,
          payment: {
            method: session.paymentMethod.method,
            ...(session.paymentMethod.brand ? { brand: session.paymentMethod.brand } : {}),
            ...(session.paymentMethod.last4 ? { last4: session.paymentMethod.last4 } : {}),
            status: 'AUTHORIZED',
          },
          // §5.8: means only that dispatch was queued, right after commit below.
          confirmationEmailQueued: emailTo !== null,
          // FR-3.8, Table 6-2: for a guest only (null for a registered user),
          // offer to create an account. If the guest accepts, the client calls
          // AUTH-EXT-01 itself.
          accountCreationOffer: identity.kind === 'guest' && emailTo ? { offered: true, email: emailTo } : null,
        };
        // §4.3 step 3, §9.6: record the idempotency result in the same
        // transaction, so a retry can never place the order twice.
        await storeResponse(tx, idempotencyKey, fp, orderId, confirmation);
        return { placed: confirmation, emailTo };
      });
    } catch (err) {
      // FR-4.8: void the payment authorization if the order cannot be completed.
      // §4.3 step 4, §5.6.3: the transaction rolled back (no order, inventory
      // unchanged, cart and session intact for a retry), so void any
      // authorization. A failed void is only logged, since the gateway is a
      // stub. A decline holds nothing to void.
      if (authorizationRef && !(err instanceof PaymentDeclinedError)) {
        paymentGateway.voidAuthorization(authorizationRef).catch((voidErr: unknown) => {
          console.error(`could not void authorization for ${authorizationRef}:`, (voidErr as Error).message);
        });
      }
      throw gatewayError(err, { atConfirm: true });
    }

    if ('replayed' in outcome) {
      sendConfirmation(res, outcome.replayed, identity, true);
      return;
    }

    // FR-4.16 (confirmation email only), §4.3 step 5, §5.8: send
    // ORDER_CONFIRMATION only after commit,
    // fire-and-forget, so no email goes out for a rolled-back order and an
    // email outage never fails the order (TC-CHK-024, TC-INT-004).
    if (outcome.emailTo) {
      try {
        notifier.orderConfirmed({
          to: outcome.emailTo,
          orderId: outcome.placed.orderId,
          total: outcome.placed.total,
          currency: outcome.placed.currency,
          items: outcome.placed.items.map(({ name, quantity, lineTotal }) => ({ name, quantity, lineTotal })),
        });
      } catch (err) {
        console.error('could not queue order confirmation email:', (err as Error).message);
      }
    }
    sendConfirmation(res, outcome.placed, identity, false);
  });

  /** The live checkout session for the caller's active cart, or null if none. */
  async function activeSession(identity: Identity): Promise<CheckoutSession | null> {
    const cart = await findCart(db, identity);
    if (cart.kind !== 'active') return null;
    const session = await loadLiveSession(db, cart.cartId);
    return session && session.step !== 'CONFIRMED' ? session : null;
  }

  return router;
}

/**
 * FR-4.9: the itemized summary, from the cart's price snapshots and the
 * configured tax and shipping rules (Table 6-7). summaryVersion fingerprints
 * everything the customer reviewed (cart, address, payment selection, tax,
 * shipping), so confirmation can tell if any of it changed (§4.2).
 */
function buildSummary(
  session: CheckoutSession,
  lines: CartLine[],
  config: CheckoutConfig,
): Omit<CheckoutSummary, 'expiresAt'> & { paymentMethod: PaymentMethodDetails } {
  const items: LineItem[] = lines.map((line) => ({ ...line, lineTotal: lineTotal(line) }));
  const totals = computeTotals(lines, config);
  const paymentMethod = session.paymentMethod as PaymentMethodDetails;
  const reviewed = { items, totals, address: session.shippingAddress, paymentMethod, contactEmail: session.contactEmail };
  const summaryVersion = `sv_${createHash('sha256').update(JSON.stringify(reviewed)).digest('hex').slice(0, 16)}`;
  return {
    checkoutId: session.id,
    step: 'REVIEWED',
    summaryVersion,
    items,
    ...totals,
    shippingAddress: session.shippingAddress,
    paymentMethod,
  };
}

/**
 * FR-4.12: the confirmation, including the order identifier, presented to the
 * user. CHK-EXT-05 201 Created. Location points at the new order for registered
 * users only, since only they can view orders (§4.1). A replay carries
 * Idempotent-Replayed: true (§9.6).
 */
function sendConfirmation(res: Response, body: OrderConfirmation, identity: Identity, replayed: boolean): void {
  if (identity.kind === 'user') res.set('Location', `/orders/${body.orderId}`);
  if (replayed) res.set('Idempotent-Replayed', 'true');
  res.status(201).json(body);
}

/** §5.6.3 Outcome Mapping: gateway outcomes to CHK-EXT-03/05 error responses. */
function gatewayError(err: unknown, { atConfirm = false } = {}): unknown {
  if (err instanceof PaymentDeclinedError) {
    return new ApiError(402, 'PAYMENT_DECLINED', 'Your payment was declined.', { declineCategory: err.category });
  }
  if (err instanceof PaymentTokenInvalidError) {
    // ICD v1.2 conflict: §5.6.3 maps an invalid token at confirmation to 422
    // PAYMENT_TOKEN_INVALID, but CHK-EXT-05's error table has no 422. This
    // answers 402 PAYMENT_DECLINED (OTHER) there; confirm with the ICD owners.
    if (atConfirm) return new ApiError(402, 'PAYMENT_DECLINED', 'Your payment was declined.', { declineCategory: 'OTHER' });
    return new ApiError(422, 'PAYMENT_TOKEN_INVALID', 'Payment details could not be verified. Please re-enter them.');
  }
  if (err instanceof PaymentGatewayTimeoutError || (err instanceof DOMException && err.name === 'TimeoutError')) {
    return new ApiError(504, 'PAYMENT_GATEWAY_TIMEOUT', 'Payment timed out. You have not been charged.');
  }
  if (err instanceof PaymentGatewayUnavailableError) {
    return new ApiError(502, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Payments are temporarily unavailable. Please try again shortly.');
  }
  return err;
}
