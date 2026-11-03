import { useCallback, useMemo, useRef, useState } from 'react';

import type { ProductSummary, SearchProducts } from './api.ts';
import { App } from './App.tsx';
import { loadSession, saveSession } from './auth-api.ts';
import type { AuthApi, Session } from './auth-api.ts';
import { LoginPage, RegisterPage } from './AuthPages.tsx';
import { httpCartApi } from './cart-api.ts';
import type { CartApi } from './cart-api.ts';
import { CartPage } from './CartPage.tsx';
import { httpCheckoutApi } from './checkout-api.ts';
import type { CheckoutApi } from './checkout-api.ts';
import { CheckoutPage } from './CheckoutPage.tsx';
import { localTokenStore } from './client.ts';
import type { ShopperCredentials } from './client.ts';
import { OrdersPage } from './OrdersPage.tsx';
import { stubPaymentSdk } from './payment-sdk.ts';
import type { PaymentSdk } from './payment-sdk.ts';
import { useCart } from './useCart.ts';

// The whole site: an account bar above the current page. No router yet; the
// page is plain state.

type View =
  | { name: 'shop' }
  | { name: 'cart' }
  | { name: 'checkout' }
  | { name: 'orders' }
  | { name: 'login'; email?: string; notice?: string; then?: View }
  | { name: 'register'; email?: string };

/** Builds a client from the shopper's credentials (the cart and checkout share them). */
export type MakeApi<T> = (creds: ShopperCredentials) => T;

export function Storefront({
  search,
  auth,
  cart: makeCartApi = httpCartApi,
  checkout: makeCheckoutApi = httpCheckoutApi,
  payments = stubPaymentSdk,
  initialSession = loadSession(),
}: {
  search: SearchProducts;
  auth: AuthApi;
  /** Pass stable functions: a new one rebuilds the client (and reloads the cart). */
  cart?: MakeApi<CartApi>;
  checkout?: MakeApi<CheckoutApi>;
  payments?: PaymentSdk;
  initialSession?: Session;
}) {
  const [view, setView] = useState<View>({ name: 'shop' });
  const [session, setSession] = useState<Session | undefined>(initialSession);
  // The clients read the token through this ref, so they always send the
  // current one without being rebuilt.
  const sessionRef = useRef(session);

  const signedIn = useCallback((next: Session | undefined) => {
    sessionRef.current = next;
    setSession(next);
    saveSession(next);
  }, []);

  const creds = useMemo<ShopperCredentials>(
    () => ({
      tokens: localTokenStore(),
      accessToken: () => sessionRef.current?.accessToken,
      async refreshAccessToken() {
        const current = sessionRef.current;
        if (!current) return undefined;
        try {
          const next = await auth.refresh(current);
          signedIn(next);
          return next.accessToken;
        } catch {
          // The refresh token is spent or revoked: the user has to sign in again.
          signedIn(undefined);
          setView({ name: 'login', email: current.user.email, notice: 'Your session has expired. Sign in again.' });
          return undefined;
        }
      },
    }),
    [auth, signedIn],
  );
  const cartApi = useMemo(() => makeCartApi(creds), [makeCartApi, creds]);
  const checkoutApi = useMemo(() => makeCheckoutApi(creds), [makeCheckoutApi, creds]);
  const cart = useCart(cartApi, session?.user.id ?? 'guest');

  async function signOut() {
    const current = session;
    signedIn(undefined);
    setView({ name: 'shop' });
    // Revoke the refresh token server-side; locally we're signed out either way.
    if (current) await auth.logout(current).catch(() => undefined);
  }

  const addToCart = useCallback((product: ProductSummary) => cart.add(product.id, 1), [cart.add]);
  const count = cart.cart?.itemCount ?? 0;
  const onAuthPage = view.name === 'login' || view.name === 'register';
  const shop = () => setView({ name: 'shop' });

  return (
    <>
      <nav className="account-bar" aria-label="Account">
        <div className="account-bar-inner">
          {view.name !== 'shop' && (
            <button type="button" className="link back" onClick={shop}>
              ← Back to shopping
            </button>
          )}
          <span className="spacer" />
          {session ? (
            <>
              <span className="greeting">Hi, {session.user.displayName}</span>
              {view.name !== 'orders' && (
                <button type="button" className="link" onClick={() => setView({ name: 'orders' })}>
                  My orders
                </button>
              )}
              <button type="button" className="link" onClick={signOut}>
                Sign out
              </button>
            </>
          ) : (
            !onAuthPage && (
              <>
                <button type="button" className="link" onClick={() => setView({ name: 'login', then: view })}>
                  Sign in
                </button>
                <button type="button" className="secondary" onClick={() => setView({ name: 'register' })}>
                  Create account
                </button>
              </>
            )
          )}
          {view.name !== 'cart' && view.name !== 'checkout' && (
            <button
              type="button"
              className="cart-button"
              aria-label={`Cart, ${count} ${count === 1 ? 'item' : 'items'}`}
              onClick={() => setView({ name: 'cart' })}
            >
              Cart <span className="badge">{count}</span>
            </button>
          )}
        </div>
      </nav>

      {view.name === 'shop' && <App search={search} onAddToCart={addToCart} />}

      {view.name === 'cart' && (
        <div className="page">
          <CartPage
            state={cart}
            signedIn={Boolean(session)}
            onShop={shop}
            onSignIn={() => setView({ name: 'login', then: { name: 'cart' } })}
            onCheckout={() => setView({ name: 'checkout' })}
          />
        </div>
      )}

      {view.name === 'checkout' && (
        <div className="page">
          <CheckoutPage
            api={checkoutApi}
            sdk={payments}
            signedInEmail={session?.user.email}
            onBackToCart={() => {
              cart.reload();
              setView({ name: 'cart' });
            }}
            onOrderPlaced={() => cart.reload()}
            onCreateAccount={(email) => setView({ name: 'register', email })}
            onViewOrders={() => setView({ name: 'orders' })}
            onShop={shop}
          />
        </div>
      )}

      {view.name === 'orders' && session && (
        <div className="page">
          <OrdersPage api={checkoutApi} onShop={shop} />
        </div>
      )}

      {view.name === 'login' && (
        <div className="page">
          <LoginPage
            api={auth}
            initialEmail={view.email}
            notice={view.notice}
            onSignedIn={(next) => {
              signedIn(next);
              // Back to where they were (e.g. the cart), else the shop.
              setView(view.then && view.then.name !== 'login' ? view.then : { name: 'shop' });
            }}
            onRegister={() => setView({ name: 'register' })}
          />
        </div>
      )}

      {view.name === 'register' && (
        <div className="page">
          <RegisterPage
            api={auth}
            initialEmail={view.email}
            onRegistered={(user) =>
              setView({
                name: 'login',
                email: user.email,
                notice: `Account created. We've sent a verification link to ${user.email}. You can sign in now.`,
              })
            }
            onSignIn={() => setView({ name: 'login' })}
          />
        </div>
      )}
    </>
  );
}
