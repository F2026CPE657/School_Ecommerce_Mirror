// The checkout wizard routes (address, payment, summary, confirm).
// Implements SRS v1.2 (docs/srs.md) FR-4.1 to FR-4.13, FR-4.16
// (ORDER_CONFIRMATION), FR-3.7 to FR-3.11 (guest checkout, availability
// re-check, cart conversion), and FR-1.19 (orders recorded against the user).
// "ICD", bare § references, and table numbers in this file mean the
// Checkout/Order Service ICD v1.2 (docs/icd/checkout-order-service.md);
// TC numbers are STP v1.1 (docs/stp.md).

import { createHash, randomUUID } from 'node:crypto';

import { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError, withTransaction } from '@ecommerce/shared';
import type { TransactionalDb } from '@ecommerce/shared';

import { clearCart, decrementInventory, getCartLines, lockCart } from './carts.ts';
import type { CartLine, CartReader } from './carts.ts';
import { PAYMENT_METHOD_NAMES } from './config.ts';
import type { CheckoutConfig } from './config.ts';
import {
  cartAlreadyConverted,
  insufficientInventory,
  stepOutOfOrder,
  summaryStale,
  validationError,
} from './errors.ts';
import { createGatewayTimer } from './gateway-timing.ts';
import { findStoredResponse, fingerprint, storeResponse } from './idempotency.ts';
import { identify } from './identity.ts';
import type { Identity, TokenConfig } from './identity.ts';
import type { AddressBook } from './integrations/address-book.ts';
import type { Notifier } from './integrations/notifier.ts';
import {
  PaymentGatewayTimeoutError,
  PaymentGatewayUnavailableError,
  PaymentTokenInvalidError,
  checkoutAttemptKey,
} from './integrations/payment-gateway.ts';
import type { AuthorizationResult, PaymentGateway } from './integrations/payment-gateway.ts';
import { computeTotals, lineTotal } from './money.ts';
import type { Totals } from './money.ts';
import { insertOrder, insertPayment } from './order-store.ts';
import type { LineItem, OrderBase } from './order-store.ts';
import { findSession, markConfirmed, saveAddressStep, savePaymentStep, saveReviewStep } from './sessions.ts';
import type { CheckoutSession, StoredPaymentMethod } from './sessions.ts';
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
  /** The Payment Integration Adapter (§5.6), normally wrapped in withResilience. */
  paymentGateway: PaymentGateway;
  addressBook: AddressBook;
  notifier: Notifier;
  /** CART-INT-01 (§5.3): normally httpCartReader, calling the Cart Service. */
  cartReader: CartReader;
  /** INTERNAL_API_KEY: the X-Internal-Key CHK-INT-01 requires (§5.9, §9.5). */
  internalApiKey: string;
  /** Where per-request gateway timings are logged (§8). Defaults to console.info. */
  log?: (line: string) => void;
}

/** ICD Table 6-2 (Order Representation), as returned by CHK-EXT-05. */
export interface OrderConfirmation extends OrderBase {
  confirmationEmailQueued: boolean;
  accountCreationOffer: { offered: true; email: string } | null;
}

/** ICD Table 6-1 (Checkout Session Representation), as returned by CHK-EXT-04. */
interface CheckoutSummary extends Totals {
  checkoutId: string;
  step: 'REVIEWED';
  summaryVersion: string;
  items: LineItem[];
  shippingAddress: Address;
  paymentMethod: StoredPaymentMethod;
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
  const { config, tokens, paymentGateway, addressBook, notifier, cartReader: carts } = deps;
  // §8 (TC-PERF-003): every gateway call is timed and reported.
  const timedGatewayCall = createGatewayTimer(deps.log ?? ((line: string) => console.info(line)));
  const router = Router();

  // ---------------------------------------------------------------------------
  // CHK-EXT-01  POST /checkout/address — Submit Shipping Address (Step 1)
  // Traces to: FR-3.7, FR-4.1, FR-4.2, FR-4.3, FR-4.4 (ICD v1.2 §5.1)
  //
  // Collects the shipping address for the acting cart (FR-4.2) and opens, or
  // updates, its checkout session (§4.2). A registered user may reference a
  // previously saved address (FR-4.4), resolved through AUTH-INT-01 (§5.4),
  // or supply a new one. A guest (FR-3.7) must supply a new address and a
  // contact email; for a registered user contactEmail is ignored and the
  // access token's email claim is used. Every required field is checked for
  // presence and format with regular expressions; no external
  // address-validation service is used (FR-4.3, §5.7). The acting cart comes
  // from the Cart Service's CART-INT-01 (§5.3), outside any transaction.
  // ---------------------------------------------------------------------------
  router.post('/checkout/address', async (req: Request, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: true });
    // 400: field formats (FR-4.3), savedAddressId XOR address, a guest's
    // contactEmail (FR-3.7, FR-4.16), and no savedAddressId for a guest
    // (FR-4.4, TC-CHK-006).
    const request = parseShippingAddressRequest(req.body, { guest: identity.kind === 'guest' });
    const contactEmail = identity.kind === 'user' ? identity.email : (request.contactEmail as string);

    // CHK-EXT-01 401/409/502 (§5.3, CART-INT-01): checkout cannot begin
    // without an ACTIVE cart holding items, each still available (FR-3.9).
    const cart = await carts.readActingCart(identity);

    // FR-4.4, AUTH-INT-01 (§5.4): fetch the saved address from the Auth
    // Service, forwarding the customer's access token so it can check that
    // they own it; 403 passes through and an unreachable Auth Service is 502,
    // before any session is written.
    let address: Address;
    let sourceAddressId: string | null = null;
    if (request.kind === 'new') {
      address = request.address;
    } else if (identity.kind === 'user') {
      address = await addressBook.getSavedAddress(request.savedAddressId, identity.accessToken);
      sourceAddressId = request.savedAddressId;
    } else {
      // Unreachable: parseShippingAddressRequest refuses a guest's savedAddressId.
      throw validationError('savedAddressId is available to signed-in customers only.', 'savedAddressId');
    }

    // §4.2 Invalidation: a new address clears any payment selection and
    // summary (done in saveAddressStep). §5.2: the session records who opened
    // it, so CHK-EXT-03 can find it without resolving the cart.
    const session = await saveAddressStep(db, {
      cartId: cart.cartId,
      userId: identity.kind === 'user' ? identity.userId : null,
      sessionTokenHash: identity.kind === 'guest' ? identity.sessionTokenHash : null,
      address,
      sourceAddressId,
      contactEmail,
      ttlSeconds: config.sessionTtlSeconds,
    });
    res.json({
      checkoutId: session.id,
      step: session.step,
      nextStep: 'PAYMENT',
      shippingAddress: session.shippingAddress,
      contactEmail: session.contactEmail,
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
  // Payment Gateway client-side SDK flow to use to get a payment token.
  // §4.1: identification only -- any valid access token or guest session
  // token is accepted; no cart is resolved and no checkout session is needed.
  // ---------------------------------------------------------------------------
  router.get('/checkout/payment-methods', async (req: Request, res: Response) => {
    identify(req, tokens, { allowGuest: true });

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
  // (brand, last four digits) shown in the summary; no expiry date is kept.
  // No funds are reserved at this step; authorization happens only at
  // confirmation (§4.3). §4.1: identification only -- the caller's open
  // session is found from the identity CHK-EXT-01 recorded on it; no cart is
  // resolved.
  // ---------------------------------------------------------------------------
  router.post('/checkout/payment-method', async (req: Request, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: true });
    const { method, paymentToken } = parsePaymentMethodSelection(req.body, config.paymentMethodsEnabled);

    // §4.2 Ordering: the caller needs an open session whose address step is
    // complete; an expired one is 410 and its token is discarded.
    const session = await findSession(db, identity);
    if (!session || session.step === 'CONFIRMED') throw stepOutOfOrder('ADDRESS');

    // §5.6.1 describeToken: 422 PAYMENT_TOKEN_INVALID if the gateway reports
    // the token as unknown, expired, or used; 502 if it can't be reached or
    // the breaker is open; 504 on timeout (§5.6.3).
    let described;
    try {
      described = await timedGatewayCall(res, 'describeToken', () => paymentGateway.describeToken(paymentToken));
    } catch (err) {
      throw gatewayError(err);
    }
    if (!described.valid) throw paymentTokenInvalid();

    // §4.2 Invalidation: a new payment selection clears any earlier summary.
    const updated = await savePaymentStep(
      db,
      session.id,
      { method, brand: described.brand, last4: described.last4 },
      paymentToken,
      config.sessionTtlSeconds,
    );
    res.json({
      checkoutId: updated.id,
      step: updated.step,
      nextStep: 'REVIEW',
      paymentMethod: updated.paymentMethod,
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
  // no inventory or funds. The cart is read through CART-INT-01 (§5.3).
  // ---------------------------------------------------------------------------
  router.get('/checkout/summary', async (req: Request, res: Response) => {
    const identity = identify(req, tokens, { allowGuest: true });

    // CART-INT-01 (§5.3): 401 / 409 CART_EMPTY when there is no ACTIVE cart or
    // all items were removed after checkout began; 409 INSUFFICIENT_INVENTORY
    // (FR-3.9); 502 DEPENDENCY_UNAVAILABLE.
    const cart = await carts.readActingCart(identity);
    // §4.2 Ordering: the summary needs a completed payment step on this
    // cart's session.
    const session = await findSession(db, identity, { cartId: cart.cartId });
    if (!session || session.step === 'CONFIRMED') throw stepOutOfOrder('ADDRESS');
    if (session.step === 'ADDRESS_COMPLETE' || !session.paymentMethod) throw stepOutOfOrder('PAYMENT');

    const summary = buildSummary(session, cart.lines, config);
    const updated = await saveReviewStep(db, session.id, summary.summaryVersion, config.sessionTtlSeconds);
    res.json({ ...summary, expiresAt: updated.expiresAt.toISOString() });
  });

  // ---------------------------------------------------------------------------
  // CHK-EXT-05  POST /checkout/confirm — Confirm and Place Order
  // Traces to: FR-1.19, FR-3.7, FR-3.8, FR-3.9, FR-3.10, FR-3.11, FR-4.7,
  //   FR-4.8, FR-4.10, FR-4.11, FR-4.12, FR-4.13, FR-4.16 (ICD v1.2 §5.1, §4.3)
  //
  // Places the order the customer has just reviewed, following §4.3:
  //  1. Outside any transaction: read the acting cart through CART-INT-01,
  //     which re-validates availability (FR-3.9); check the session is
  //     REVIEWED and the summaryVersion still matches (409 SUMMARY_STALE).
  //  2. Still outside any transaction: authorize the order total through the
  //     Payment Integration Adapter, keyed by the checkout attempt key
  //     (FR-4.7). A decline (402), invalid token (422), timeout (504, after a
  //     void) or unavailable gateway (502) ends the request with no database
  //     change.
  //  3. One short transaction with no network call inside it: lock the cart
  //     row (still ACTIVE and unchanged), decrement inventory (FR-4.13),
  //     write the address snapshot, order, items, AUTHORIZED payment and
  //     status history (FR-4.10, FR-4.11), convert and clear the cart
  //     (FR-3.10, FR-3.11), mark the session CONFIRMED, store the 201 for
  //     idempotency, commit.
  //  4. If that transaction fails it is rolled back, then the authorization
  //     is voided with the same checkout attempt key (FR-4.8).
  //  5. After commit, ORDER_CONFIRMATION is queued (FR-4.16).
  // The 201 body is the order confirmation presented to the user (FR-4.12);
  // for a guest checkout (FR-3.7) it carries the account-creation offer
  // (FR-3.8). For every non-2xx response nothing was persisted, inventory is
  // unchanged, the cart is still ACTIVE, and no idempotency record is stored
  // (TC-DB-002, TC-INT-002, TC-REL-002).
  // ---------------------------------------------------------------------------
  router.post('/checkout/confirm', async (req: Request, res: Response) => {
    const idempotencyKey = parseIdempotencyKey(req.get('Idempotency-Key'));
    const identity = identify(req, tokens, { allowGuest: true });
    const body = parseConfirmOrderRequest(req.body);
    const fp = fingerprint(identity, body);

    // §9.6: a repeat with the same Idempotency-Key, body, and identity within
    // 24 hours returns the original 201 with Idempotent-Replayed: true and does
    // nothing else (TC-CHK-016). A different body or identity is 409
    // IDEMPOTENCY_KEY_REUSED. Only successful confirmations are stored.
    const stored = await findStoredResponse<OrderConfirmation>(db, idempotencyKey, fp);
    if (stored) {
      sendConfirmation(res, stored, identity, true);
      return;
    }

    // §4.3 step 1, before any transaction: the acting cart from CART-INT-01
    // (401 / 409 CART_EMPTY / 409 INSUFFICIENT_INVENTORY / 502, §5.3), the
    // REVIEWED session for it (409 REVIEW; 410 if it expired, which also
    // discards its token, §4.2), and the summaryVersion check (409
    // SUMMARY_STALE, FR-4.9).
    const cart = await carts.readActingCart(identity);
    const session = await findSession(db, identity, { cartId: cart.cartId });
    if (!session || session.step !== 'REVIEWED' || !session.paymentMethod || !session.paymentToken) {
      throw stepOutOfOrder('REVIEW');
    }
    const summary = buildSummary(session, cart.lines, config);
    if (body.summaryVersion !== summary.summaryVersion || session.summaryVersion !== summary.summaryVersion) {
      throw summaryStale();
    }

    // §4.3 step 2, FR-4.7, §5.6: authorize the order total before any
    // transaction opens, so no gateway call is made while row locks are held
    // (TC-CHK-010, TC-DB-007). The checkout attempt key (§5.6.1) is the
    // gateway idempotency key for this authorization and any void of it.
    const attemptKey = checkoutAttemptKey(session.id, idempotencyKey);
    const paymentMethod = session.paymentMethod;
    const paymentToken = session.paymentToken;
    let authorization: AuthorizationResult;
    try {
      authorization = await timedGatewayCall(res, 'authorize', () =>
        paymentGateway.authorize({
          checkoutAttemptKey: attemptKey,
          amount: summary.total,
          currency: summary.currency,
          paymentToken,
        }),
      );
    } catch (err) {
      // §5.6.3: a timed-out authorization may have been approved, so it is
      // voided (504). An invalid token (422) or an unreachable gateway (502)
      // holds nothing.
      if (err instanceof PaymentGatewayTimeoutError) await voidAttempt(res, attemptKey, null);
      throw gatewayError(err);
    }
    // §5.6.3 Declined: 402 PAYMENT_DECLINED with the declineCategory; nothing
    // is held, so nothing is voided.
    if (!authorization.approved) {
      throw new ApiError('PAYMENT_DECLINED', 'Your payment was declined.', {
        declineCategory: authorization.declineCategory ?? 'OTHER',
      });
    }
    const gatewayReference = authorization.gatewayReference ?? attemptKey;

    let outcome: { replayed: OrderConfirmation } | { placed: OrderConfirmation };
    try {
      // §4.3 step 3: one short local transaction; no network call inside it.
      outcome = await withTransaction(db, async (tx) => {
        // §5.3: lock the originating cart row (SELECT ... FOR UPDATE) and
        // check it is still ACTIVE. Two confirmations of the same cart run one
        // after the other: the second sees CONVERTED and gets 409
        // CART_ALREADY_CONVERTED, or, with the same Idempotency-Key, the first
        // one's replayed result.
        const status = await lockCart(tx, cart.cartId);
        if (status !== 'ACTIVE') {
          const replayed = await findStoredResponse<OrderConfirmation>(tx, idempotencyKey, fp);
          if (replayed) return { replayed };
          throw cartAlreadyConverted();
        }

        // Under the lock, the session and cart must still be exactly what was
        // reviewed ("ACTIVE and unchanged"). An expiry here is only reported;
        // the write that discards the token runs outside a transaction (§4.2).
        const locked = await findSession(tx, identity, { cartId: cart.cartId, forUpdate: true, markExpired: false });
        if (!locked || locked.id !== session.id || locked.step !== 'REVIEWED') throw stepOutOfOrder('REVIEW');
        const lines = await getCartLines(tx, cart.cartId);
        if (buildSummary(locked, lines, config).summaryVersion !== summary.summaryVersion) throw summaryStale();

        // FR-4.13, §5.5: decrement inventory for every line, in ascending
        // productId order, never below zero. Stock taken by a concurrent order
        // since CART-INT-01's re-check is 409 INSUFFICIENT_INVENTORY listing
        // the productIds; everything rolls back and the authorization is voided
        // below (TC-CHK-019, TC-CHK-020).
        const short = await decrementInventory(tx, lines);
        if (short.length > 0) throw insufficientInventory(short);

        // FR-4.10, FR-4.11: create the persistent order record (status PLACED)
        // with a unique orderId. Each cart line's name and price snapshot are
        // copied into the order items and never change (SRS §3.4, TC-DB-004).
        // §5.2: the address snapshot goes into order_shipping_addresses, with
        // the saved address it came from, if any.
        const orderId = randomUUID();
        const createdAt = await insertOrder(tx, {
          orderId,
          userId: identity.kind === 'user' ? identity.userId : null,
          contactEmail: session.contactEmail,
          totals: summary,
          shippingAddress: session.shippingAddress,
          sourceAddressId: session.sourceAddressId,
          items: summary.items,
        });

        // Table 6-5: record the payment authorized in step 2 as AUTHORIZED.
        await insertPayment(tx, { orderId, gatewayReference, method: paymentMethod, amount: summary.total });

        // CART-INT-02, FR-3.10, FR-3.11 (§5.3): convert the cart (guarded on
        // status ACTIVE; 409 CART_ALREADY_CONVERTED otherwise) and delete its
        // items in the same transaction, so no order exists without a cleared
        // cart and no cart is cleared without an order.
        await clearCart(tx, cart.cartId);
        // Mark the session CONFIRMED; §9.2: discard the token.
        await markConfirmed(tx, session.id);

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
          payment: { ...paymentMethod, status: 'AUTHORIZED' },
          // §5.8: means only that dispatch is queued, right after commit below.
          confirmationEmailQueued: true,
          // FR-3.8, Table 6-2: for a guest only (null for a registered user),
          // offer to create an account. If the guest accepts, the client calls
          // AUTH-EXT-01 itself.
          accountCreationOffer: identity.kind === 'guest' ? { offered: true, email: session.contactEmail } : null,
        };
        // §9.6: record the 201 in the same transaction, so a retry can never
        // place the order twice and a failure stores nothing.
        await storeResponse(tx, idempotencyKey, fp, confirmation);
        return { placed: confirmation };
      });
    } catch (err) {
      // FR-4.8, §4.3 step 4, §5.6.3: the transaction has been rolled back (no
      // order, inventory unchanged, cart and session intact for a retry); only
      // now, with no transaction open (TC-DB-007), is the approved
      // authorization voided with the same checkout attempt key (TC-CHK-012).
      await voidAttempt(res, attemptKey, authorization.gatewayReference);
      throw err;
    }

    if ('replayed' in outcome) {
      // A concurrent confirmation with the same Idempotency-Key placed the
      // order. Its authorization used the same checkout attempt key, so the
      // gateway returned that same authorization, which must not be voided.
      sendConfirmation(res, outcome.replayed, identity, true);
      return;
    }

    // FR-4.16, §4.3 step 5, §5.8: send ORDER_CONFIRMATION to
    // orders.contact_email only after commit, fire-and-forget, so no email
    // goes out for a rolled-back order and an email outage never fails the
    // order (TC-CHK-024, TC-INT-004).
    const placed = outcome.placed;
    try {
      notifier.send({
        to: session.contactEmail,
        template: 'ORDER_CONFIRMATION',
        data: {
          orderId: placed.orderId,
          status: placed.status,
          previousStatus: null,
          items: placed.items.map(({ name, quantity, lineTotal: total }) => ({ name, quantity, lineTotal: total })),
          total: placed.total,
          currency: placed.currency,
        },
      });
    } catch (err) {
      console.error('could not queue order confirmation email:', (err as Error).message);
    }
    sendConfirmation(res, placed, identity, false);
  });

  /**
   * §5.6.3: voids an authorization made by CHK-EXT-05, keyed by the checkout
   * attempt key, through the adapter (bounded by its timeout and circuit
   * breaker, §5.6.2). Called only with no transaction open. If the void fails
   * or is not accepted, that is only logged: the gateway is a stub and holds
   * no real funds (TC-CHK-013).
   */
  async function voidAttempt(res: Response, attemptKey: string, gatewayReference: string | null): Promise<void> {
    try {
      const accepted = await timedGatewayCall(res, 'void', () =>
        paymentGateway.voidAuthorization({ checkoutAttemptKey: attemptKey, gatewayReference }),
      );
      if (!accepted) console.error(`payment gateway did not accept the void for checkout attempt ${attemptKey}`);
    } catch (err) {
      console.error(`could not void the authorization for checkout attempt ${attemptKey}:`, (err as Error).message);
    }
  }

  return router;
}

/**
 * FR-4.9: the itemized summary, from the cart's price snapshots and the
 * configured tax and shipping rules (Table 6-7). summaryVersion fingerprints
 * everything the customer reviewed (cart, address, payment selection, tax,
 * shipping), so confirmation can tell if any of it changed (§4.2).
 */
function buildSummary(session: CheckoutSession, lines: CartLine[], config: CheckoutConfig): CheckoutSummary {
  const items: LineItem[] = lines.map((line) => ({ ...line, lineTotal: lineTotal(line) }));
  const totals = computeTotals(lines, config);
  const paymentMethod = session.paymentMethod as StoredPaymentMethod;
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

function paymentTokenInvalid(): ApiError {
  return new ApiError('PAYMENT_TOKEN_INVALID', 'Payment details could not be verified. Please re-enter them.');
}

/** §5.6.3 Outcome Mapping: adapter errors to CHK-EXT-03/05 error responses. */
function gatewayError(err: unknown): unknown {
  if (err instanceof PaymentTokenInvalidError) return paymentTokenInvalid();
  if (err instanceof PaymentGatewayTimeoutError) {
    return new ApiError('PAYMENT_GATEWAY_TIMEOUT', 'Payment timed out. You have not been charged.');
  }
  if (err instanceof PaymentGatewayUnavailableError) {
    return new ApiError('PAYMENT_GATEWAY_UNAVAILABLE', 'Payments are temporarily unavailable. Please try again shortly.');
  }
  return err;
}
