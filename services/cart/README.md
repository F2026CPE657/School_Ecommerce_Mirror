# Shopping Cart service
Capability thread: **Shopping Cart**. Holds each user's cart: add, update, and remove items.

Package `@ecommerce/cart`. Same shape as every service:

- `src/app.ts` -- `createApp(db)` builds the Express app. Add routes between the health router and the 404 handler. Dependencies are injected so tests can stub them (see `@ecommerce/shared/testing`).
- `src/server.ts` -- starts the app. Default port **3003** in the dev container; `3000` inside its container.
- `test/` -- Vitest tests.

## Commands (from the repo root)
- `npm run dev -w @ecommerce/cart` -- run it in the dev container with reload on save
- `npm test -w @ecommerce/cart` -- run its tests
- `curl localhost:3003/health` (liveness) / `curl localhost:3003/ready` (can reach the database)
- `docker build --build-arg SERVICE=cart -t ecommerce/cart .` -- build its image

Code shared with other services belongs in `packages/shared/`, not here.
