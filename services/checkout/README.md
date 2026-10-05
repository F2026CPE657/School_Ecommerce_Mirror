# Checkout service
Capability thread: **Checkout**. Turns a cart into an order, using Cart for the items and Product Search for current prices.

Package `@ecommerce/checkout`. Same shape as every service:

- `src/app.ts` -- `createApp(db)` builds the Express app. Add routes between the health router and the 404 handler. Dependencies are injected so tests can stub them (see `@ecommerce/shared/testing`).
- `src/server.ts` -- starts the app. Default port **3004** in the dev container; `3000` inside its container.
- `test/` -- Vitest tests.

## Commands (from the repo root)
- `npm run dev -w @ecommerce/checkout` -- run it in the dev container with reload on save
- `npm test -w @ecommerce/checkout` -- run its tests
- `curl localhost:3004/health` (liveness) / `curl localhost:3004/ready` (can reach the database)
- `docker build --build-arg SERVICE=checkout -t ecommerce/checkout .` -- build its image

Code shared with other services belongs in `packages/shared/`, not here.
