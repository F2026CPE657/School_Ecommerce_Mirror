# Web (storefront)
The pages customers use, built with React and Vite. Package `@ecommerce/web`.

The page talks only to the API gateway, on its own origin under `/api` (e.g. `GET /api/products`); it never calls a service directly. The plan is for the gateway to route `/` to this service and `/api/...` to the others, so the browser sees one origin (no CORS, and auth cookies just work).

## Status
- **Site frame** (`src/Storefront.tsx`): a sticky navigation bar (logo back to the shop, Shop, My orders when signed in, the account controls, and the cart with its item count) and a footer.
- **Product search** (`src/App.tsx`, `src/Filters.tsx`; FR-2.1, FR-2.3, FR-2.4, FR-2.10; ICD PCAT-EXT-01, PCAT-EXT-03): search box, results grid, paging, sort order (always shown), and filters that appear after a search -- category (including its subcategories), price range (quick ranges or typed bounds), and brand, with a "Reset filters" button. Searching for a category's name ("cheese", "dairy", "fruit"; any case, singular or plural) shows that category, and searching for a brand's name ("oatly", "city bakery") shows that brand, because the service only matches product names and descriptions; a link offers the plain text search instead. Filtering and sorting are done by the Product Search Service, so paging stays correct. The brand list is collected from the first 100 products, since the API has no brands endpoint.
- Not yet in the integration deployment, Kubernetes, or the image workflow. The root `Dockerfile` has no build step, which this service needs (`vite build`).

## Layout
- `index.html`, `src/main.tsx` -- the page's entry point.
- `src/App.tsx`, `src/styles.css` -- the search page.
- `src/api.ts` -- product and category calls (`searchProducts`, `listCategories`), plus an in-memory sample catalog with the same filters (`stubSearchProducts`, `stubListCategories`) for tests.
- `src/app.ts`, `src/server.ts` -- a small Express server for the *built* site: serves `dist/` plus `GET /health` and `GET /ready` (always ready; there's no database). Default port **3005**.
- `test/` -- Vitest tests. Component tests (`*.test.tsx`) run in jsdom; the rest in Node.
- `tsconfig.json` -- this workspace needs browser types and JSX, so it has its own; the root `npm run typecheck` runs it too.

## Commands (from the repo root)
- `npm run dev:web` -- the Vite dev server at `http://localhost:3005`, reloading on save. It forwards `/api/*` to the gateway (`GATEWAY_URL`, default `http://localhost:3000`).
- `npm test -w @ecommerce/web` -- run its tests.
- `npm run build -w @ecommerce/web` then `npm start -w @ecommerce/web` -- build into `dist/` and serve it on port 3005.
