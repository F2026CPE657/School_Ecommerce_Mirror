# Web (storefront)
The pages customers use, built with React and Vite. Package `@ecommerce/web`.

The page talks only to the API gateway, on its own origin under `/api` (e.g. `GET /api/products`); it never calls a service directly. The plan is for the gateway to route `/` to this service and `/api/...` to the others, so the browser sees one origin (no CORS, and auth cookies just work).

## Status
- **Product search** (`src/App.tsx`, FR-2.1, ICD PCAT-EXT-01): search box, results grid, paging. **Stubbed**: the gateway doesn't route `/api/products` yet, so `src/main.tsx` passes `stubSearchProducts` (the `initdb.sql` sample catalog, matched by plain substring rather than the real fuzzy search). Once the gateway forwards it, swap in `searchProducts` from `src/api.ts`.
- Not yet in the integration deployment, Kubernetes, or the image workflow. The root `Dockerfile` has no build step, which this service needs (`vite build`).

## Layout
- `index.html`, `src/main.tsx` -- the page's entry point.
- `src/App.tsx`, `src/styles.css` -- the search page.
- `src/api.ts` -- calls to the gateway (`searchProducts`) and the stub (`stubSearchProducts`).
- `src/app.ts`, `src/server.ts` -- a small Express server for the *built* site: serves `dist/` plus `GET /health` and `GET /ready` (always ready; there's no database). Default port **3005**.
- `test/` -- Vitest tests. Component tests (`*.test.tsx`) run in jsdom; the rest in Node.
- `tsconfig.json` -- this workspace needs browser types and JSX, so it has its own; the root `npm run typecheck` runs it too.

## Commands (from the repo root)
- `npm run dev:web` -- the Vite dev server at `http://localhost:3005`, reloading on save. It forwards `/api/*` to the gateway (`GATEWAY_URL`, default `http://localhost:3000`).
- `npm test -w @ecommerce/web` -- run its tests.
- `npm run build -w @ecommerce/web` then `npm start -w @ecommerce/web` -- build into `dist/` and serve it on port 3005.
