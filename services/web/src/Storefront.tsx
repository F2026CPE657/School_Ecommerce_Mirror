import { useCallback, useMemo, useRef, useState } from 'react';

import type { GetProduct, ListCategories, ProductSummary, SearchProducts } from './api.ts';
import { App } from './App.tsx';
import type { ShopCart } from './App.tsx';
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
import { httpProfileApi } from './profile-api.ts';
import type { ProfileApi } from './profile-api.ts';
import { ProfilePage } from './ProfilePage.tsx';
import { stubPaymentSdk } from './payment-sdk.ts';
import type { PaymentSdk } from './payment-sdk.ts';
import { SearchBox } from './SearchBox.tsx';
import type { SearchBoxControl } from './SearchBox.tsx';
import { useCart } from './useCart.ts';

// The whole site: an account bar above the current page. No router yet; the
// page is plain state.

type View =
  | { name: 'shop' }
  | { name: 'cart' }
  | { name: 'checkout' }
  | { name: 'orders' }
  | { name: 'profile' }
  | { name: 'login'; email?: string; notice?: string; then?: View }
  | { name: 'register'; email?: string };

/** Builds a client from the shopper's credentials (the cart and checkout share them). */
export type MakeApi<T> = (creds: ShopperCredentials) => T;

export function Storefront({
  search,
  categories,
  product,
  auth,
  cart: makeCartApi = httpCartApi,
  checkout: makeCheckoutApi = httpCheckoutApi,
  profile: makeProfileApi = httpProfileApi,
  payments = stubPaymentSdk,
  initialSession = loadSession(),
}: {
  search: SearchProducts;
  /** The category list for the search filters (optional). */
  categories?: ListCategories;
  /** One product's details, shown when its card is clicked (optional). */
  product?: GetProduct;
  auth: AuthApi;
  /** Pass stable functions: a new one rebuilds the client (and reloads the cart). */
  cart?: MakeApi<CartApi>;
  checkout?: MakeApi<CheckoutApi>;
  profile?: MakeApi<ProfileApi>;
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
  const profileApi = useMemo(() => makeProfileApi(creds), [makeProfileApi, creds]);
  const cart = useCart(cartApi, session?.user.id ?? 'guest');

  async function signOut() {
    const current = session;
    signedIn(undefined);
    setView({ name: 'shop' });
    // Revoke the refresh token server-side; locally we're signed out either way.
    if (current) await auth.logout(current).catch(() => undefined);
  }

  // The cart as the product cards see it: how many of each product, and the
  // changes they can make.
  const shopCart = useMemo<ShopCart>(
    () => ({
      lines: new Map((cart.cart?.items ?? []).map((i) => [i.productId, { itemId: i.id, quantity: i.quantity }])),
      add: (product: ProductSummary) => cart.add(product.id, 1),
      setQuantity: cart.setQuantity,
      remove: cart.remove,
    }),
    [cart.cart, cart.add, cart.setQuantity, cart.remove],
  );
  const count = cart.cart?.itemCount ?? 0;
  const onAuthPage = view.name === 'login' || view.name === 'register';
  // "Shop" and the logo always open a fresh shop page: every product, no
  // search or filters. A new key remounts it, also when it's already showing.
  const [shopVisit, setShopVisit] = useState(0);
  const shop = () => {
    setShopVisit((n) => n + 1);
    setSearchText('');
    setSubmitted({ text: '', seq: 0 });
    setView({ name: 'shop' });
  };

  // The navigation bar's search box. The shop page does the searching; a
  // search from another page goes to the shop with it.
  const [searchText, setSearchText] = useState('');
  const [submitted, setSubmitted] = useState({ text: '', seq: 0 });
  function submitSearch() {
    setSubmitted((s) => ({ text: searchText, seq: s.seq + 1 }));
    if (view.name !== 'shop') setView({ name: 'shop' });
  }
  const searchBox: SearchBoxControl = { value: searchText, onChange: setSearchText, submitted };

  return (
    <>
      <header className="site-header">
        <nav className="navbar" aria-label="Main">
          <button type="button" className="logo" aria-label="FreshCart home" onClick={shop}>
            <svg viewBox="0 0 32 32" aria-hidden="true">
              <path className="logo-leaf" d="M16 3c7 4 10 10 7 17-2 5-7 8-12 7 0-9 2-17 5-24Z" />
              <path className="logo-vein" d="M11 27c1-7 3-13 6-19" />
            </svg>
            <span>FreshCart</span>
          </button>

          <ul className="nav-links">
            <li>
              <button
                type="button"
                className="nav-link"
                aria-current={view.name === 'shop' ? 'page' : undefined}
                onClick={shop}
              >
                Shop
              </button>
            </li>
            {session && (
              <li>
                <button
                  type="button"
                  className="nav-link"
                  aria-current={view.name === 'orders' ? 'page' : undefined}
                  onClick={() => setView({ name: 'orders' })}
                >
                  My orders
                </button>
              </li>
            )}
            {session && (
              <li>
                <button
                  type="button"
                  className="nav-link"
                  aria-current={view.name === 'profile' ? 'page' : undefined}
                  onClick={() => setView({ name: 'profile' })}
                >
                  Profile
                </button>
              </li>
            )}
          </ul>

          <SearchBox
            className="search nav-search"
            value={searchText}
            onChange={setSearchText}
            onSubmit={submitSearch}
          />

          <div className="nav-actions">
            {session ? (
              <>
                <button
                  type="button"
                  className="user"
                  title="Your profile"
                  onClick={() => setView({ name: 'profile' })}
                >
                  <span className="avatar" aria-hidden="true">
                    {session.user.displayName.charAt(0).toUpperCase()}
                  </span>
                  <span className="greeting">Hi, {session.user.displayName}</span>
                </button>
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
            <button
              type="button"
              className="cart-button"
              aria-label={`Cart, ${count} ${count === 1 ? 'item' : 'items'}`}
              aria-current={view.name === 'cart' ? 'page' : undefined}
              onClick={() => setView({ name: 'cart' })}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3 4h2l2.4 10.2a1 1 0 0 0 1 .8h8.9a1 1 0 0 0 1-.7L21 8H6.2" />
                <circle cx="9.5" cy="19.5" r="1.5" />
                <circle cx="17.5" cy="19.5" r="1.5" />
              </svg>
              <span className="cart-label">Cart</span>
              <span className="badge">{count}</span>
            </button>
          </div>
        </nav>
      </header>

      {view.name === 'shop' && <App
          key={shopVisit}
          search={search}
          categories={categories}
          details={product}
          cart={shopCart}
          searchBox={searchBox}
        />}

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

      {view.name === 'profile' && session && (
        <div className="page">
          <ProfilePage
            api={profileApi}
            email={session.user.email}
            // Keep the session's copy in step, e.g. the name in the navigation bar.
            onUserChange={(user) => sessionRef.current && signedIn({ ...sessionRef.current, user })}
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
      <footer className="site-footer">
        <p>
          <strong>FreshCart</strong> · Fresh groceries, delivered.
        </p>
        <p className="footer-note">Demo store: no real payments are taken and no emails are sent.</p>
      </footer>
    </>
  );
}
