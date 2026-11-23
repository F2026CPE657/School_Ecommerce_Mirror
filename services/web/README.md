# Web (storefront)
The pages customers use, built with React and Vite. Package `@ecommerce/web`.

The page talks only to the API gateway, on its own origin under `/api` (e.g. `GET /api/products`); it never calls a service directly. The gateway serves both: `/api/...` goes to the services (with the `/api` prefix removed), and every other `GET` (`/`, `/assets/...`) comes from this service. The browser sees one origin, so there's no CORS to deal with. Page requests don't count against the gateway's per-IP rate limit; API calls do.

## Status
<<<<<<< HEAD
- **Site frame** (`src/Storefront.tsx`): a sticky navigation bar (logo back to the shop, Shop, My orders when signed in, the account controls, and the cart with its item count) and a footer.
- **Product search** (`src/App.tsx`, `src/Filters.tsx`; FR-2.1, FR-2.3, FR-2.4, FR-2.10; ICD PCAT-EXT-01, PCAT-EXT-03): search box, results grid, paging, sort order (always shown), and filters that appear after a search -- category (including its subcategories), price range (quick ranges or typed bounds), and brand, with a "Reset filters" button. Searching for a category's name ("cheese", "dairy", "fruit"; any case, singular or plural) shows that category, and searching for a brand's name ("oatly", "city bakery") shows that brand, because the service only matches product names and descriptions; a link offers the plain text search instead. Filtering and sorting are done by the Product Search Service, so paging stays correct. The brand list is collected from the first 100 products, since the API has no brands endpoint.
- Not yet in the integration deployment, Kubernetes, or the image workflow. The root `Dockerfile` has no build step, which this service needs (`vite build`).

## Layout
- `index.html`, `src/main.tsx` -- the page's entry point.
- `src/App.tsx`, `src/styles.css` -- the search page.
- `src/api.ts` -- product and category calls (`searchProducts`, `listCategories`), plus an in-memory sample catalog with the same filters (`stubSearchProducts`, `stubListCategories`) for tests.
- `src/app.ts`, `src/server.ts` -- a small Express server for the *built* site: serves `dist/` plus `GET /health` and `GET /ready` (always ready; there's no database). Default port **3005**.
=======
- **Product search** (`src/App.tsx`, FR-2.1, ICD PCAT-EXT-01): search box, results grid, paging. Calls the Product Search Service (`searchProducts` in `src/api.ts`).
- **Sign in / create account** (`src/AuthPages.tsx`): the Auth Service.
- **Cart** (`src/CartPage.tsx`, `src/useCart.ts`): the Cart Service, as a guest (the `X-Cart-Session-Token` is kept in `localStorage`) or signed in.
- **Checkout** (`src/CheckoutPage.tsx`): the Checkout Service. Card details go to `src/payment-sdk.ts`, a stand-in for the payment provider's browser SDK that matches the Checkout Service's stub payment gateway.
- **Order history** (`src/OrdersPage.tsx`): the Checkout Service.
- No router yet: the current page is plain React state (`src/Storefront.tsx`), so the address bar always shows `/`.
- **Container:** the root `Dockerfile` builds it (`docker build --build-arg SERVICE=web -t ecommerce/web .`): a build stage runs `vite build`, and the image gets only `dist/`, the server, and its production dependencies. Deployed in the kind cluster (`k8s/base/web.yaml`; the storefront is at `http://localhost:8081`) and in the Docker Compose dev deployment (`npm run integrate`; the storefront is at `http://localhost:8080`), and published by the image workflow.

## Layout
- `index.html`, `src/main.tsx` -- the page's entry point; wires the real API clients into `Storefront`.
- `src/Storefront.tsx` -- the whole site: an account bar above the current page.
- `src/App.tsx`, `src/AuthPages.tsx`, `src/CartPage.tsx`, `src/CheckoutPage.tsx`, `src/OrdersPage.tsx`, `src/styles.css` -- the pages.
- `src/client.ts` -- what every shopper call has in common: the access token, the guest cart token, one refresh on an expired token.
- `src/api.ts`, `src/auth-api.ts`, `src/cart-api.ts`, `src/checkout-api.ts` -- calls to the gateway, one file per service. `src/api.ts` also has `stubSearchProducts`, a server-free stand-in for search used by the tests.
- `src/app.ts`, `src/server.ts` -- a small Express server for the *built* site: serves `dist/` plus `GET /health` and `GET /ready` (always ready; there's no database). Default port **3005**; the gateway finds it at `WEB_URL`.
>>>>>>> origin/main
- `test/` -- Vitest tests. Component tests (`*.test.tsx`) run in jsdom; the rest in Node.
- `tsconfig.json` -- this workspace needs browser types and JSX, so it has its own; the root `npm run typecheck` runs it too.

## Commands (from the repo root)
- `npm run dev:web` -- the Vite dev server at `http://localhost:3005`, reloading on save. It forwards `/api/*` unchanged to the gateway (`GATEWAY_URL`, default `http://localhost:3000`).
- `npm test -w @ecommerce/web` -- run its tests.
- `npm run build -w @ecommerce/web` then `npm start -w @ecommerce/web` -- build into `dist/` and serve it on port 3005. With the gateway running too (`npm run dev`), the whole site is at `http://localhost:3000`.
