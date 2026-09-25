# Product Search service
Capability thread: **Product Search**. Lists and searches the product catalog.

Package `@ecommerce/product-search`. Same shape as every service:

- `src/app.ts` -- `createApp(db)` builds the Express app. Add routes between the health router and the 404 handler. Dependencies are injected so tests can stub them (see `@ecommerce/shared/testing`).
- `src/server.ts` -- starts the app. Default port **3002** in the dev container; `3000` inside its container.
- `test/` -- Vitest tests.

## Commands (from the repo root)
- `npm run dev -w @ecommerce/product-search` -- run it in the dev container with reload on save
- `npm test -w @ecommerce/product-search` -- run its tests
- `curl localhost:3002/health` (liveness) / `curl localhost:3002/ready` (can reach the database)
- `docker build --build-arg SERVICE=product-search -t ecommerce/product-search .` -- build its image

Code shared with other services belongs in `packages/shared/`, not here.
