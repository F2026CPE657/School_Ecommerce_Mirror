import { useEffect, useState } from 'react';

import { formatMoney } from './cart-api.ts';
import type { CartItem } from './cart-api.ts';
import type { CartState } from './useCart.ts';

// The cart page (FR-3.2 remove, FR-3.3 change quantity, FR-3.4 line totals
// and subtotal). Every change is sent to the Cart Service, and the page shows
// the cart it sends back.

export function CartPage({
  state,
  signedIn,
  onShop,
  onSignIn,
  onCheckout,
}: {
  state: CartState;
  signedIn: boolean;
  onShop: () => void;
  onSignIn: () => void;
  onCheckout: () => void;
}) {
  const { cart, loadError, mergeNotice, dismissMergeNotice, reload } = state;

  return (
    <main className="cart-page">
      <h2>Your cart</h2>

      {mergeNotice && (
        <p className="notice" role="status">
          {mergeNotice}{' '}
          <button type="button" className="link" onClick={dismissMergeNotice}>
            Dismiss
          </button>
        </p>
      )}

      {loadError && !cart && (
        <p className="status error" role="alert">
          Couldn't load your cart: {loadError}{' '}
          <button type="button" className="link" onClick={reload}>
            Try again
          </button>
        </p>
      )}

      {!cart && !loadError && <p className="status">Loading…</p>}

      {cart && cart.items.length === 0 && (
        <div className="cart-empty">
          <p className="status">Your cart is empty.</p>
          <button type="button" onClick={onShop}>
            Start shopping
          </button>
        </div>
      )}

      {cart && cart.items.length > 0 && (
        <div className="cart-layout">
          <ul className="cart-lines">
            {cart.items.map((item) => (
              <CartLine key={item.id} item={item} state={state} />
            ))}
          </ul>

          <aside className="cart-summary" aria-label="Order summary">
            <div className="summary-row">
              <span>
                Subtotal ({cart.itemCount} {cart.itemCount === 1 ? 'item' : 'items'})
              </span>
              <strong>{formatMoney(cart.subtotal)}</strong>
            </div>
            <p className="summary-note">Delivery and tax are calculated at checkout.</p>
            <button type="button" onClick={onCheckout}>
              Proceed to checkout
            </button>
            {!signedIn && (
              <p className="summary-note">
                <button type="button" className="link" onClick={onSignIn}>
                  Sign in
                </button>{' '}
                to use saved addresses and keep your cart across devices, or check out as a guest. Your items come with
                you.
              </p>
            )}
            <button type="button" className="link" onClick={onShop}>
              Continue shopping
            </button>
          </aside>
        </div>
      )}
    </main>
  );
}

function CartLine({ item, state }: { item: CartItem; state: CartState }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // What's typed in the box; sent on blur or Enter.
  const [draft, setDraft] = useState(String(item.quantity));
  useEffect(() => setDraft(String(item.quantity)), [item.quantity]);

  async function run(request: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await request();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setDraft(String(item.quantity));
    } finally {
      setBusy(false);
    }
  }

  function change(quantity: number) {
    if (quantity === item.quantity) return;
    if (quantity < 1) void run(() => state.remove(item.id));
    else void run(() => state.setQuantity(item.id, quantity));
  }

  function commitDraft() {
    const quantity = Number(draft);
    if (!Number.isInteger(quantity) || quantity < 0) {
      setDraft(String(item.quantity));
      return;
    }
    change(quantity);
  }

  return (
    <li className="cart-line" aria-busy={busy}>
      <div className="cart-line-main">
        <h3 className="cart-line-name">{item.name}</h3>
        <p className="cart-line-price">{formatMoney(item.unitPriceSnapshot)} each</p>
      </div>

      <div className="stepper" role="group" aria-label={`Quantity of ${item.name}`}>
        <button
          type="button"
          aria-label={item.quantity === 1 ? `Remove ${item.name}` : `Decrease ${item.name}`}
          disabled={busy}
          onClick={() => change(item.quantity - 1)}
        >
          −
        </button>
        <input
          type="number"
          inputMode="numeric"
          min={1}
          aria-label={`${item.name} quantity`}
          value={draft}
          disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitDraft}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitDraft();
          }}
        />
        <button
          type="button"
          aria-label={`Increase ${item.name}`}
          disabled={busy}
          onClick={() => change(item.quantity + 1)}
        >
          +
        </button>
      </div>

      <strong className="cart-line-total">{formatMoney(item.lineTotal)}</strong>

      <button
        type="button"
        className="link remove"
        aria-label={`Remove ${item.name} from cart`}
        disabled={busy}
        onClick={() => void run(() => state.remove(item.id))}
      >
        Remove
      </button>

      {error && (
        <p className="field-error cart-line-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
