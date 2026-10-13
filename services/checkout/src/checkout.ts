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

/** OpenAPI OrderConfirmation: what confirmOrder returns (Table 6-2). */
export interface OrderConfirmation extends OrderBase {
  confirmationEmailQueued: boolean;
  accountCreationOffer: { offered: boolean; email: string } | null;
}

/** OpenAPI CheckoutSummary. */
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
 * The checkout wizard (ICD §5.1, CHK-EXT-01..05). FR-4.1: checkout is a
 * sequence of steps (address, then payment method, then review, then
 * confirm), and a step called out of order answers 409
 * CHECKOUT_STEP_OUT_OF_ORDER (ICD §4.2).
 */
export function createCheckoutRouter(db: TransactionalDb, deps: CheckoutDependencies): Router {
  const { config, tokens, paymentGateway, addressValidator, addressBook, notifier } = deps;
  const router = Router();

  // ---------------------------------------------------------------------------
  // CHK-EXT-01: Submit shipping address (Step 1).
  // Implements FR-4.1, FR-4.2 (collect a shipping address), FR-4.3 (validate
  // it), FR-4.4 (registered users may pick a saved address), and FR-3.7
  // (guests can check out without an account).
  // ---------------------------------------------------------------------------
  router.post('/checkout/address', async (req: Request, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: true });
    const request = parseShippingAddressRequest(req.body);

    // FR-4.4: saved addresses belong to accounts, so a guest can't use one.
    if (request.kind === 'saved' && identity.kind === 'guest') throw unauthorized('Sign in to use a saved address.');

    // FR-3.7: a guest must give an email address for the order confirmation.
    // For a registered user the email comes from their account, so a supplied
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

    // You can't check out an empty cart.
    const cart = await findCart(db, identity);
    if (cart.kind !== 'active' || (await getCartLines(db, cart.cartId)).length === 0) throw cartEmpty();

    // FR-4.4: a saved address is fetched from the Auth Service, which checks
    // that it belongs to this user (403 otherwise, 404 if it doesn't exist).
    // FR-4.3: a new address has already passed local validation above.
    let entered: Address;
    if (request.kind === 'new') {
      entered = request.address;
    } else if (identity.kind === 'user') {
      entered = await addressBook.getSavedAddress(request.savedAddressId, identity.accessToken);
    } else {
      throw unauthorized('Sign in to use a saved address.');
    }

    // FR-4.3, TC-INT-005/006: the third-party validator may correct the
    // address (NORMALIZED) or reject it as undeliverable (422). If it's down,
    // checkout continues with the address as entered, marked UNVERIFIED.
    const validated = await validateAddress(addressValidator, entered, config.addressValidationTimeoutMs);
    if (validated.result === 'UNDELIVERABLE') {
      throw new ApiError(422, 'ADDRESS_UNDELIVERABLE', "We can't deliver to this address.");
    }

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
  // CHK-EXT-02: List available payment methods.
  // Implements FR-4.5: offers only the methods enabled by
  // PAYMENT_METHODS_ENABLED. Needs a valid caller, but no checkout session.
  // ---------------------------------------------------------------------------
  router.get('/checkout/payment-methods', async (req: Request, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: true });
    // A guest's token must still belong to a cart (401 otherwise).
    if (identity.kind === 'guest') await findCart(db, identity);

    res.json({
      paymentMethods: config.paymentMethodsEnabled.map((method) => ({
        method,
        displayName: PAYMENT_METHOD_NAMES[method],
        // Card details go straight from the browser to the gateway's SDK, which
        // returns a token; they never touch this service (TC-SEC-004).
        tokenization: 'GATEWAY_CLIENT_SDK',
      })),
    });
  });

  // ---------------------------------------------------------------------------
  // CHK-EXT-03: Select payment method (Step 2).
  // Implements FR-4.1 (requires the address step first) and FR-4.5 (accept a
  // supported payment method). Only the gateway's opaque token is accepted;
  // raw card fields are rejected and never logged (TC-SEC-004). No money is
  // reserved here.
  // ---------------------------------------------------------------------------
  router.post('/checkout/payment-method', async (req: Request, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: true });
    const { method, paymentToken } = parsePaymentMethodSelection(req.body, config.paymentMethodsEnabled);

    const session = await activeSession(identity);
    if (!session) throw stepOutOfOrder('ADDRESS');

    // Ask the gateway what the token is, so the customer can see the card
    // brand and last four digits they chose. 422 if the token is unusable.
    let details: PaymentMethodDetails;
    try {
      details = await paymentGateway.describeToken(paymentToken, method, AbortSignal.timeout(config.paymentGatewayTimeoutMs));
    } catch (err) {
      throw gatewayError(err);
    }

    // ICD §4.2: choosing a payment method again invalidates any earlier review.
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
  // CHK-EXT-04: Retrieve order summary for review (Step 3).
  // Implements FR-4.1 (requires the payment step first) and FR-4.7 (the
  // customer reviews an itemized summary with tax, shipping, and total before
  // submitting). Unit prices are the cart's price snapshots.
  // ---------------------------------------------------------------------------
  router.get('/checkout/summary', async (req: Request, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: true });

    const cart = await findCart(db, identity);
    if (cart.kind !== 'active') throw cartEmpty();
    const session = await loadLiveSession(db, cart.cartId);
    if (!session || session.step === 'CONFIRMED') throw stepOutOfOrder('ADDRESS');
    if (session.step === 'ADDRESS_COMPLETE' || !session.paymentMethod) throw stepOutOfOrder('PAYMENT');

    const lines = await getCartLines(db, cart.cartId);
    if (lines.length === 0) throw cartEmpty();

    const summary = buildSummary(session, lines, config);
    const updated = await saveReviewStep(db, session.id, summary.summaryVersion, config.sessionTtlSeconds);
    res.json({ ...summary, expiresAt: updated.expiresAt.toISOString() });
  });

  // ---------------------------------------------------------------------------
  // CHK-EXT-05: Confirm and place the order.
  // Implements FR-4.6 (authorize payment), FR-4.8 (create the order with
  // immutable prices), FR-4.9 (send a confirmation email), FR-4.12 (don't
  // oversell inventory), FR-3.9 (convert the cart into the order), FR-3.10
  // (clear the cart afterwards), FR-3.8 (offer a guest an account), and
  // FR-1.15 (registered users' orders go into their history).
  //
  // ICD §4.3: all of it happens in one database transaction. If anything
  // fails, the transaction rolls back: no order exists, inventory is
  // unchanged, and the cart stays ACTIVE (TC-DB-002, TC-INT-002).
  // ---------------------------------------------------------------------------
  router.post('/checkout/confirm', async (req: Request, res: Response) => {
    const idempotencyKey = parseIdempotencyKey(req.get('Idempotency-Key'));
    const identity = identify(req, tokens, { allowGuest: true });
    const body = parseConfirmOrderRequest(req.body);
    const fp = fingerprint(identity, body);

    // ICD §9.6, TC-REL-002: a retry of a request that already placed an order
    // gets the original response back, and no second order or charge.
    const stored = await findStoredResponse<OrderConfirmation>(db, idempotencyKey, fp);
    if (stored) {
      sendConfirmation(res, stored, identity, true);
      return;
    }

    // Set once the gateway has been asked to authorize, so a rollback after
    // that point can release the authorization.
    let authorizationRef: string | undefined;
    let outcome: { replayed: OrderConfirmation } | { placed: OrderConfirmation; emailTo: string | null };
    try {
      outcome = await withTransaction(db, async (tx) => {
        // CART-INT-01: lock and read the cart. A second confirmation of the
        // same cart waits here until the first commits or rolls back.
        const cart = await findCart(tx, identity, { forUpdate: true });
        if (cart.kind === 'converted') {
          // The same request may have just been placed by a concurrent retry.
          const replayed = await findStoredResponse<OrderConfirmation>(tx, idempotencyKey, fp);
          if (replayed) return { replayed };
          throw cartAlreadyConverted();
        }
        if (cart.kind === 'none') throw cartEmpty();

        const session = await loadLiveSession(tx, cart.cartId, { forUpdate: true });
        if (!session || session.step !== 'REVIEWED' || !session.paymentMethod || !session.paymentToken) {
          throw stepOutOfOrder('REVIEW');
        }

        const lines = await getCartLines(tx, cart.cartId);
        if (lines.length === 0) throw cartEmpty();

        // FR-4.7: the customer must be confirming exactly what they reviewed.
        // If the cart, address, or payment changed since, they review again.
        const summary = buildSummary(session, lines, config);
        if (body.summaryVersion !== summary.summaryVersion || session.summaryVersion !== summary.summaryVersion) {
          throw new ApiError(409, 'SUMMARY_STALE', 'Your order changed since you reviewed it. Please review again.');
        }

        // PCAT-INT-02, FR-4.12, TC-CHK-012: take the items out of stock, or
        // refuse the whole order if any is short.
        const short = await decrementInventory(tx, lines);
        if (short.length > 0) {
          throw new ApiError(409, 'INSUFFICIENT_INVENTORY', 'Some items are no longer available in the requested quantity.', {
            productIds: short,
          });
        }

        // FR-4.8: write the order, its line items, and its address snapshot.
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

        // FR-4.6, TC-CHK-006: authorize the total with the Payment Gateway.
        authorizationRef = orderId;
        const { gatewayReference } = await paymentGateway.authorize(
          { paymentToken: session.paymentToken, amount: summary.total, currency: summary.currency, reference: orderId },
          AbortSignal.timeout(config.paymentGatewayTimeoutMs),
        );
        await insertPayment(tx, {
          orderId,
          gatewayReference,
          method: session.paymentMethod,
          amount: summary.total,
          currency: summary.currency,
        });

        // CART-INT-02, FR-3.9, FR-3.10: the cart becomes the order and is emptied.
        await clearCart(tx, cart.cartId);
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
          // FR-4.9: queued right after commit, below.
          confirmationEmailQueued: emailTo !== null,
          // FR-3.8: after a guest checkout, offer to create an account with the
          // email they gave. The client calls the Auth Service if they accept.
          accountCreationOffer: identity.kind === 'guest' && emailTo ? { offered: true, email: emailTo } : null,
        };
        // ICD §9.6: saved with the order, so a retry can never place it twice.
        await storeResponse(tx, idempotencyKey, fp, orderId, confirmation);
        return { placed: confirmation, emailTo };
      });
    } catch (err) {
      // ICD §4.3: the transaction rolled back, so release any authorization
      // the gateway may have made (best effort; a decline holds no funds).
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

    // FR-4.9, TC-INT-004: the confirmation email goes out only after commit,
    // and an email failure never undoes the order.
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
 * FR-4.7: the itemized summary, from the cart's price snapshots and the
 * configured tax and shipping rules. `summaryVersion` fingerprints everything
 * the customer reviewed, so confirm can tell if any of it has changed.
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
 * 201 with the order. Location points at the new order for registered users
 * only, since guests can't view orders. A replay carries Idempotent-Replayed.
 */
function sendConfirmation(res: Response, body: OrderConfirmation, identity: Identity, replayed: boolean): void {
  if (identity.kind === 'user') res.set('Location', `/orders/${body.orderId}`);
  if (replayed) res.set('Idempotent-Replayed', 'true');
  res.status(201).json(body);
}

/** Translates the payment gateway's errors into the ICD's error responses. */
function gatewayError(err: unknown, { atConfirm = false } = {}): unknown {
  if (err instanceof PaymentDeclinedError) {
    return new ApiError(402, 'PAYMENT_DECLINED', 'Your payment was declined.', { declineCategory: err.category });
  }
  if (err instanceof PaymentTokenInvalidError) {
    // confirmOrder has no 422; a token the gateway won't honor is a decline there.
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
