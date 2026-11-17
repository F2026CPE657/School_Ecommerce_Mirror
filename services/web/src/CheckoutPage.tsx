import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

import { Field, inputProps } from './AuthPages.tsx';
import {
  addressProblems,
  CheckoutRequestError,
  COUNTRIES,
  formatAddress,
  formatPayment,
  newIdempotencyKey,
} from './checkout-api.ts';
import type {
  Address,
  AddressChoice,
  CheckoutApi,
  CheckoutStep,
  CheckoutSummary,
  OrderConfirmation,
  PaymentMethodCode,
  PaymentMethodOption,
  SavedAddress,
} from './checkout-api.ts';
import { formatMoney } from './client.ts';
import { CardError, TEST_CARDS } from './payment-sdk.ts';
import type { CardDetails, PaymentSdk } from './payment-sdk.ts';

// The checkout wizard (FR-4.1): address -> payment -> review -> confirmation.
// The Checkout Service enforces the order of the steps (ICD §4.2); when it
// says a step is out of order, expired, or stale, the page goes back to the
// step it names.

type Step = 'ADDRESS' | 'PAYMENT' | 'REVIEW' | 'DONE';

/**
 * Shown on every step: the store is a class project, so nobody should type
 * real personal or payment details into it. Not dismissible.
 */
export function DemoWarning() {
  return (
    <aside className="demo-warning" role="note" aria-label="School project notice">
      <strong>This is a school project, not a real store.</strong> Don't enter real personal
      information: use a made-up name, address, and email, and one of the test cards on the
      payment step. Nothing is shipped and no payment is made.
    </aside>
  );
}

/** A message for the top of the current step. `cart` adds a link back to the cart. */
type Banner = { message: string; tone: 'error' | 'info'; cart?: boolean };

export function CheckoutPage({
  api,
  sdk,
  signedInEmail,
  onBackToCart,
  onOrderPlaced,
  onCreateAccount,
  onViewOrders,
  onShop,
}: {
  api: CheckoutApi;
  sdk: PaymentSdk;
  /** The signed-in user's email, or undefined for a guest. */
  signedInEmail: string | undefined;
  onBackToCart: () => void;
  /** Called once the order is placed (the cart is now empty). */
  onOrderPlaced: (order: OrderConfirmation) => void;
  onCreateAccount: (email: string) => void;
  onViewOrders: () => void;
  onShop: () => void;
}) {
  const [step, setStep] = useState<Step>('ADDRESS');
  const [banner, setBanner] = useState<Banner>();
  const [order, setOrder] = useState<OrderConfirmation>();
  // Kept here so going back a step shows what was entered.
  const [address, setAddress] = useState<Address>(EMPTY_ADDRESS);
  const [contactEmail, setContactEmail] = useState('');

  function go(next: Step, notice?: Banner) {
    setStep(next);
    setBanner(notice);
  }

  /**
   * Moves to where an error says the customer must go, or shows it here.
   * Returns true if it moved.
   */
  function recover(err: unknown): boolean {
    if (!(err instanceof CheckoutRequestError)) {
      setBanner({ tone: 'error', message: err instanceof Error ? err.message : String(err) });
      return false;
    }
    const error = { tone: 'error' as const, message: err.message };
    switch (err.code) {
      case 'CHECKOUT_STEP_OUT_OF_ORDER':
        go(toStep(err.requiredStep ?? 'ADDRESS'), error);
        return true;
      case 'CHECKOUT_SESSION_EXPIRED':
        go('ADDRESS', error);
        return true;
      case 'PAYMENT_DECLINED':
      case 'PAYMENT_TOKEN_INVALID':
        go('PAYMENT', error);
        return true;
      case 'CART_EMPTY':
      case 'INSUFFICIENT_INVENTORY':
      case 'CART_ALREADY_CONVERTED':
        setBanner({ ...error, cart: true });
        return false;
      case 'UNAUTHORIZED':
        // A guest with no cart at all.
        setBanner({ ...error, cart: !signedInEmail });
        return false;
      default:
        setBanner(error);
        return false;
    }
  }

  if (step === 'DONE' && order) {
    return (
      <Confirmation
        order={order}
        guest={!signedInEmail}
        onCreateAccount={onCreateAccount}
        onViewOrders={onViewOrders}
        onShop={onShop}
      />
    );
  }

  return (
    <main className="checkout-page">
      <h2>Checkout</h2>
      <DemoWarning />
      <Progress step={step} onGo={(s) => go(s)} />

      {banner && (
        <p
          className={banner.tone === 'error' ? 'status error banner' : 'notice'}
          role={banner.tone === 'error' ? 'alert' : 'status'}
        >
          {banner.message}
          {banner.cart && (
            <>
              {' '}
              <button type="button" className="link" onClick={onBackToCart}>
                Review your cart
              </button>
            </>
          )}
        </p>
      )}

      {step === 'ADDRESS' && (
        <AddressStep
          api={api}
          signedIn={Boolean(signedInEmail)}
          address={address}
          onAddress={setAddress}
          contactEmail={contactEmail}
          onContactEmail={setContactEmail}
          onDone={() => go('PAYMENT')}
          onError={recover}
        />
      )}
      {step === 'PAYMENT' && (
        <PaymentStep
          api={api}
          sdk={sdk}
          onBack={() => go('ADDRESS')}
          onDone={() => go('REVIEW')}
          onError={recover}
          clearBanner={() => setBanner(undefined)}
        />
      )}
      {step === 'REVIEW' && (
        <ReviewStep
          api={api}
          onEdit={(s) => go(s)}
          onPlaced={(placed) => {
            setOrder(placed);
            go('DONE');
            onOrderPlaced(placed);
          }}
          onError={recover}
          onNotice={(message) => setBanner({ tone: 'info', message })}
          clearBanner={() => setBanner(undefined)}
        />
      )}
    </main>
  );
}

const EMPTY_ADDRESS: Address = { line1: '', line2: '', city: '', region: '', postalCode: '', country: 'US' };

function toStep(step: CheckoutStep): Step {
  return step;
}

const STEPS: readonly { step: Exclude<Step, 'DONE'>; label: string }[] = [
  { step: 'ADDRESS', label: 'Address' },
  { step: 'PAYMENT', label: 'Payment' },
  { step: 'REVIEW', label: 'Review' },
];

/** "1 Address · 2 Payment · 3 Review"; earlier steps can be revisited. */
function Progress({ step, onGo }: { step: Step; onGo: (step: Step) => void }) {
  const current = STEPS.findIndex((s) => s.step === step);
  return (
    <ol className="progress" aria-label="Checkout steps">
      {STEPS.map((s, i) => (
        <li
          key={s.step}
          className={i === current ? 'current' : i < current ? 'done' : undefined}
          aria-current={i === current ? 'step' : undefined}
        >
          {i < current ? (
            <button type="button" className="link" onClick={() => onGo(s.step)}>
              {i + 1}. {s.label}
            </button>
          ) : (
            <span>
              {i + 1}. {s.label}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

// --- Step 1: address ------------------------------------------------------------

function AddressStep({
  api,
  signedIn,
  address,
  onAddress,
  contactEmail,
  onContactEmail,
  onDone,
  onError,
}: {
  api: CheckoutApi;
  signedIn: boolean;
  address: Address;
  onAddress: (a: Address) => void;
  contactEmail: string;
  onContactEmail: (email: string) => void;
  onDone: () => void;
  onError: (err: unknown) => boolean;
}) {
  const [saved, setSaved] = useState<SavedAddress[]>([]);
  /** A saved address id, or 'new'. */
  const [choice, setChoice] = useState<string>('new');
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const [serverFields, setServerFields] = useState<Record<string, string>>({});

  // FR-4.4: a signed-in customer can pick a saved address. If they can't be
  // loaded (e.g. the email isn't verified yet), the new-address form is enough.
  useEffect(() => {
    if (!signedIn) return;
    let current = true;
    api.savedAddresses().then(
      (list) => {
        if (!current) return;
        setSaved(list);
        const preferred = list.find((a) => a.isDefault) ?? list[0];
        if (preferred) setChoice(preferred.id);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [api, signedIn]);

  const usingNew = choice === 'new';
  const problems = usingNew ? addressProblems(address) : {};
  const emailProblem =
    !signedIn && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail.trim()) ? 'Enter a valid email address.' : undefined;
  // Local problems show once the customer tries to continue; the server's at once.
  const errors: Record<string, string | undefined> = {
    ...(touched ? problems : {}),
    ...(touched && emailProblem ? { contactEmail: emailProblem } : {}),
    ...serverFields,
  };

  function set(key: keyof Address, value: string) {
    onAddress({ ...address, [key]: value });
    setServerFields(({ [`address.${key}`]: _, ...rest }) => rest);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (Object.keys(problems).length > 0 || emailProblem) return;

    const request: AddressChoice = usingNew
      ? { address: { ...trimmed(address), line2: address.line2?.trim() || null } }
      : { savedAddressId: choice };
    setBusy(true);
    try {
      await api.submitAddress(request, signedIn ? undefined : contactEmail.trim());
      onDone();
    } catch (err) {
      if (err instanceof CheckoutRequestError) setServerFields(err.fields);
      onError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="checkout-form" onSubmit={onSubmit} noValidate>
      <h3>Where should we deliver?</h3>

      {!signedIn && (
        <Field id="contact-email" label="Email for your receipt" error={errors.contactEmail}>
          <input
            {...inputProps('contact-email', errors.contactEmail)}
            type="email"
            autoComplete="email"
            value={contactEmail}
            onChange={(e) => {
              onContactEmail(e.target.value);
              setServerFields(({ contactEmail: _, ...rest }) => rest);
            }}
          />
        </Field>
      )}

      {saved.length > 0 && (
        <fieldset className="choices">
          <legend>Saved addresses</legend>
          {saved.map((a) => (
            <label key={a.id} className="choice">
              <input type="radio" name="address" checked={choice === a.id} onChange={() => setChoice(a.id)} />
              <span>
                {formatAddress(a)}
                {a.isDefault && <span className="tag">Default</span>}
              </span>
            </label>
          ))}
          <label className="choice">
            <input type="radio" name="address" checked={usingNew} onChange={() => setChoice('new')} />
            <span>A new address</span>
          </label>
        </fieldset>
      )}

      {usingNew && (
        <div className="address-fields">
          <Field id="address-line1" label="Address" error={errors['address.line1']}>
            <input
              {...inputProps('address-line1', errors['address.line1'])}
              autoComplete="address-line1"
              maxLength={200}
              value={address.line1}
              onChange={(e) => set('line1', e.target.value)}
            />
          </Field>
          <Field id="address-line2" label="Apartment, suite, etc. (optional)" error={errors['address.line2']}>
            <input
              {...inputProps('address-line2', errors['address.line2'])}
              autoComplete="address-line2"
              maxLength={200}
              value={address.line2 ?? ''}
              onChange={(e) => set('line2', e.target.value)}
            />
          </Field>
          <div className="field-row">
            <Field id="address-city" label="City" error={errors['address.city']}>
              <input
                {...inputProps('address-city', errors['address.city'])}
                autoComplete="address-level2"
                maxLength={100}
                value={address.city}
                onChange={(e) => set('city', e.target.value)}
              />
            </Field>
            <Field id="address-region" label="State / province" error={errors['address.region']}>
              <input
                {...inputProps('address-region', errors['address.region'])}
                autoComplete="address-level1"
                maxLength={100}
                value={address.region}
                onChange={(e) => set('region', e.target.value)}
              />
            </Field>
          </div>
          <div className="field-row">
            <Field id="address-postal" label="Postal code" error={errors['address.postalCode']}>
              <input
                {...inputProps('address-postal', errors['address.postalCode'])}
                autoComplete="postal-code"
                maxLength={20}
                value={address.postalCode}
                onChange={(e) => set('postalCode', e.target.value)}
              />
            </Field>
            <Field id="address-country" label="Country" error={errors['address.country']}>
              <select
                {...inputProps('address-country', errors['address.country'])}
                autoComplete="country"
                value={address.country}
                onChange={(e) => set('country', e.target.value)}
              >
                {COUNTRIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </div>
      )}

      <div className="step-actions">
        <button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Continue to payment'}
        </button>
      </div>
    </form>
  );
}

function trimmed(a: Address): Address {
  return {
    line1: a.line1.trim(),
    line2: a.line2,
    city: a.city.trim(),
    region: a.region.trim(),
    postalCode: a.postalCode.trim(),
    country: a.country,
  };
}

// --- Step 2: payment ------------------------------------------------------------

function PaymentStep({
  api,
  sdk,
  onBack,
  onDone,
  onError,
  clearBanner,
}: {
  api: CheckoutApi;
  sdk: PaymentSdk;
  onBack: () => void;
  onDone: () => void;
  onError: (err: unknown) => boolean;
  clearBanner: () => void;
}) {
  const [methods, setMethods] = useState<PaymentMethodOption[]>();
  const [method, setMethod] = useState<PaymentMethodCode>();
  const [card, setCard] = useState<CardDetails>({ number: '', expiry: '', cvc: '', name: '' });
  const [cardErrors, setCardErrors] = useState<Partial<Record<keyof CardDetails, string>>>({});
  const [busy, setBusy] = useState(false);
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    let current = true;
    setMethods(undefined);
    api.paymentMethods().then(
      (list) => {
        if (!current) return;
        setMethods(list);
        setMethod((m) => m ?? list[0]?.method);
      },
      (err: unknown) => {
        if (current) {
          setMethods([]);
          onError(err);
        }
      },
    );
    return () => {
      current = false;
    };
    // onError is a new function every render; reloading is driven by `reloads` only.
  }, [api, reloads]);

  function setField(key: keyof CardDetails, value: string) {
    setCard({ ...card, [key]: value });
    setCardErrors(({ [key]: _, ...rest }) => rest);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!method) return;
    setBusy(true);
    clearBanner();
    try {
      // The card goes to the provider's SDK; FreshCart only sees the token.
      const paymentToken = method === 'CARD' ? await sdk.tokenizeCard(card) : await sdk.walletToken();
      await api.selectPayment(method, paymentToken);
      onDone();
    } catch (err) {
      if (err instanceof CardError) setCardErrors(err.fields);
      else onError(err);
    } finally {
      setBusy(false);
    }
  }

  if (!methods) return <p className="status">Loading payment options…</p>;
  if (methods.length === 0) {
    return (
      <div className="step-actions">
        <button type="button" onClick={() => setReloads((n) => n + 1)}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <form className="checkout-form" onSubmit={onSubmit} noValidate>
      <h3>How would you like to pay?</h3>
      <fieldset className="choices">
        <legend className="visually-hidden">Payment method</legend>
        {methods.map((m) => (
          <label key={m.method} className="choice">
            <input type="radio" name="method" checked={method === m.method} onChange={() => setMethod(m.method)} />
            <span>{m.displayName}</span>
          </label>
        ))}
      </fieldset>

      {method === 'CARD' && (
        <div className="card-fields">
          <Field id="card-number" label="Card number" error={cardErrors.number}>
            <input
              {...inputProps('card-number', cardErrors.number)}
              inputMode="numeric"
              autoComplete="cc-number"
              placeholder="1234 1234 1234 1234"
              value={card.number}
              onChange={(e) => setField('number', e.target.value)}
            />
          </Field>
          <div className="field-row">
            <Field id="card-expiry" label="Expiry (MM/YY)" error={cardErrors.expiry}>
              <input
                {...inputProps('card-expiry', cardErrors.expiry)}
                inputMode="numeric"
                autoComplete="cc-exp"
                placeholder="MM/YY"
                value={card.expiry}
                onChange={(e) => setField('expiry', e.target.value)}
              />
            </Field>
            <Field id="card-cvc" label="Security code" error={cardErrors.cvc}>
              <input
                {...inputProps('card-cvc', cardErrors.cvc)}
                inputMode="numeric"
                autoComplete="cc-csc"
                placeholder="123"
                value={card.cvc}
                onChange={(e) => setField('cvc', e.target.value)}
              />
            </Field>
          </div>
          <Field id="card-name" label="Name on card" error={cardErrors.name}>
            <input
              {...inputProps('card-name', cardErrors.name)}
              autoComplete="cc-name"
              value={card.name}
              onChange={(e) => setField('name', e.target.value)}
            />
          </Field>
          <p className="summary-note">
            Your card details go straight to our payment provider; FreshCart never sees them.
          </p>
          <details className="test-cards">
            <summary>Test cards (no real payment is made)</summary>
            <ul>
              {TEST_CARDS.map((c) => (
                <li key={c.number}>
                  <button type="button" className="link" onClick={() => setField('number', c.number)}>
                    {c.number}
                  </button>{' '}
                  — {c.outcome}
                </li>
              ))}
            </ul>
            <p>Use any future expiry date and any 3-digit code.</p>
          </details>
        </div>
      )}

      <div className="step-actions">
        <button type="button" className="secondary" onClick={onBack}>
          Back
        </button>
        <button type="submit" disabled={busy || !method}>
          {busy ? 'Checking…' : method === 'DIGITAL_WALLET' ? 'Continue with digital wallet' : 'Continue to review'}
        </button>
      </div>
    </form>
  );
}

// --- Step 3: review and place the order -----------------------------------------

function ReviewStep({
  api,
  onEdit,
  onPlaced,
  onError,
  onNotice,
  clearBanner,
}: {
  api: CheckoutApi;
  onEdit: (step: Step) => void;
  onPlaced: (order: OrderConfirmation) => void;
  onError: (err: unknown) => boolean;
  onNotice: (message: string) => void;
  clearBanner: () => void;
}) {
  const [summary, setSummary] = useState<CheckoutSummary>();
  const [failed, setFailed] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [reloads, setReloads] = useState(0);
  // One Idempotency-Key per reviewed summary: a retry after a network failure
  // or timeout resends the same key, so the order can't be placed twice
  // (ICD §9.6). A changed summary needs a new key.
  const attempt = useRef<{ version: string; key: string }>(undefined);

  useEffect(() => {
    let current = true;
    setFailed(false);
    api.summary().then(
      (s) => current && setSummary(s),
      (err: unknown) => {
        if (!current) return;
        setFailed(true);
        onError(err);
      },
    );
    return () => {
      current = false;
    };
    // As above: onError is left out on purpose.
  }, [api, reloads]);

  async function place() {
    if (!summary) return;
    if (attempt.current?.version !== summary.summaryVersion) {
      attempt.current = { version: summary.summaryVersion, key: newIdempotencyKey() };
    }
    setPlacing(true);
    clearBanner();
    try {
      onPlaced(await api.confirm(summary.summaryVersion, attempt.current.key));
    } catch (err) {
      if (err instanceof CheckoutRequestError && err.code === 'SUMMARY_STALE') {
        onNotice(err.message);
        setSummary(undefined);
        setReloads((n) => n + 1);
      } else {
        onError(err);
      }
    } finally {
      setPlacing(false);
    }
  }

  if (!summary) {
    if (!failed) return <p className="status">Preparing your order summary…</p>;
    return (
      <div className="step-actions">
        <button type="button" onClick={() => setReloads((n) => n + 1)}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="review">
      <h3>Review your order</h3>
      <OrderLines items={summary.items} currency={summary.currency} />

      <div className="review-details">
        <Section title="Delivering to" onEdit={() => onEdit('ADDRESS')}>
          {formatAddress(summary.shippingAddress)}
        </Section>
        <Section title="Paying with" onEdit={() => onEdit('PAYMENT')}>
          {formatPayment(summary.paymentMethod)}
        </Section>
      </div>

      <TotalsTable totals={summary} />

      <div className="step-actions">
        <button type="button" className="secondary" onClick={() => onEdit('PAYMENT')}>
          Back
        </button>
        <button type="button" disabled={placing} onClick={place}>
          {placing ? 'Placing order…' : `Place order · ${formatMoney(summary.total, summary.currency)}`}
        </button>
      </div>
    </div>
  );
}

function Section({ title, onEdit, children }: { title: string; onEdit?: () => void; children: ReactNode }) {
  return (
    <section className="review-section">
      <div className="review-section-head">
        <h4>{title}</h4>
        {onEdit && (
          <button type="button" className="link" aria-label={`Change ${title.toLowerCase()}`} onClick={onEdit}>
            Change
          </button>
        )}
      </div>
      <p>{children}</p>
    </section>
  );
}

// --- Shared by the review, confirmation, and order pages -------------------------

export function OrderLines({ items, currency }: { items: CheckoutSummary['items']; currency: string }) {
  return (
    <table className="order-lines">
      <thead>
        <tr>
          <th scope="col">Item</th>
          <th scope="col" className="num">
            Qty
          </th>
          <th scope="col" className="num">
            Price
          </th>
          <th scope="col" className="num">
            Total
          </th>
        </tr>
      </thead>
      <tbody>
        {items.map((item) => (
          <tr key={item.productId}>
            <td>{item.name}</td>
            <td className="num">{item.quantity}</td>
            <td className="num">{formatMoney(item.unitPrice, currency)}</td>
            <td className="num">{formatMoney(item.lineTotal, currency)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function TotalsTable({
  totals,
}: {
  totals: { subtotal: string; tax: string; shippingFee: string; total: string; currency: string };
}) {
  const money = (amount: string) => formatMoney(amount, totals.currency);
  return (
    <dl className="totals">
      <div>
        <dt>Subtotal</dt>
        <dd>{money(totals.subtotal)}</dd>
      </div>
      <div>
        <dt>Tax</dt>
        <dd>{money(totals.tax)}</dd>
      </div>
      <div>
        <dt>Delivery</dt>
        <dd>{money(totals.shippingFee)}</dd>
      </div>
      <div className="grand">
        <dt>Total</dt>
        <dd>{money(totals.total)}</dd>
      </div>
    </dl>
  );
}

// --- Step 4: confirmation -------------------------------------------------------

function Confirmation({
  order,
  guest,
  onCreateAccount,
  onViewOrders,
  onShop,
}: {
  order: OrderConfirmation;
  guest: boolean;
  onCreateAccount: (email: string) => void;
  onViewOrders: () => void;
  onShop: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Move focus to the result, so screen readers announce it.
  useEffect(() => heading.current?.focus(), []);

  return (
    <main className="checkout-page confirmation">
      <h2 ref={heading} tabIndex={-1}>
        Thank you! Your order is placed.
      </h2>
      <p className="order-number">
        Order number <code>{order.orderId}</code>
      </p>
      {order.confirmationEmailQueued && (
        <p className="summary-note">We're emailing your receipt. It can take a few minutes to arrive.</p>
      )}

      <OrderLines items={order.items} currency={order.currency} />
      <div className="review-details">
        <Section title="Delivering to">{formatAddress(order.shippingAddress)}</Section>
        <Section title="Paid with">{formatPayment(order.payment)}</Section>
      </div>
      <TotalsTable totals={order} />

      {guest && order.accountCreationOffer && (
        <div className="notice offer">
          <p>
            <strong>Save your details for next time.</strong> Create an account with {order.accountCreationOffer.email}{' '}
            to check out faster and keep a cart across devices.
          </p>
          <button type="button" onClick={() => onCreateAccount(order.accountCreationOffer!.email)}>
            Create an account
          </button>
        </div>
      )}

      <div className="step-actions">
        {!guest && (
          <button type="button" className="secondary" onClick={onViewOrders}>
            View your orders
          </button>
        )}
        <button type="button" onClick={onShop}>
          Continue shopping
        </button>
      </div>
    </main>
  );
}
