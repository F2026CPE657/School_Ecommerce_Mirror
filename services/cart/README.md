# Shopping Cart service
Capability thread: **Shopping Cart**. Holds each user's cart: add, update, and remove items.

Package `@ecommerce/cart`. Same shape as every service:

- `src/app.ts` -- `createApp(db)` builds the Express app. Add routes between the health router and the 404 handler. Dependencies are injected so tests can stub them (see `@ecommerce/shared/testing`).
- `src/server.ts` -- starts the app. Default port **3003** in the dev container; `3000` inside its container.
- `test/` -- Vitest tests.

## Endpoints
Per the Cart Service OpenAPI document / ICD v1.0. Every `/cart/*` request acts on one cart: a registered user's (`Authorization: Bearer <access token>`) or a guest's (`X-Cart-Session-Token: <token>`). With neither header, the first request that needs a cart creates a guest cart and returns its token in the `X-Cart-Session-Token` response header; the client must send it from then on. An unknown, expired (30 days unused), or converted guest token gets a new cart and token the same way.

| Method & path | ICD | Code |
|---|---|---|
| `GET /cart` | CART-EXT-01 | `src/carts.ts` |
| `POST /cart/items` | CART-EXT-02 | `src/carts.ts` |
| `PATCH /cart/items/{itemId}` | CART-EXT-03 | `src/carts.ts` |
| `DELETE /cart/items/{itemId}` | CART-EXT-04 | `src/carts.ts` |
| `GET /internal/carts/{cartId}` | CART-INT-01 | `src/internal.ts` |
| `POST /internal/carts/{cartId}/clear` | CART-INT-02 | `src/internal.ts` |

`/internal/*` requires a service token (`sub: "checkout"`), and the gateway must never route it. Adding or adjusting an item checks the product and its stock through the Product Search Service's PCAT-INT-01 (`src/catalog.ts`); if that service is unreachable the request gets `502 DEPENDENCY_UNAVAILABLE`.

The tables are `carts` and `cart_items` in `.devcontainer/initdb.sql`.

## Configuration
| Variable | Default | |
|---|---|---|
| `PRODUCT_SEARCH_URL` | `http://localhost:3002` | Where PCAT-INT-01 lives |
| `JWT_SECRET` | unset | HS256 secret for client access tokens from the Auth Service. Unset: every `Authorization` header on `/cart/*` gets `401` (guests still work). |
| `SERVICE_JWT_SECRET` | unset | HS256 secret for service tokens, both Checkout's to `/internal/*` and the ones Cart sends Product Search. Must match Product Search's. Unset: every `/internal/*` request gets `401`, and adding or adjusting items gets `502` (Product Search rejects the lookup). |

The integration deployment sets all three (`.devcontainer/docker-compose.yml`).

To try it locally, run Product Search (`npm run dev:search`) and Cart (`npm run dev:cart`) side by side, with the same `SERVICE_JWT_SECRET` in both services' `.env` files.

## Commands (from the repo root)
- `npm run dev -w @ecommerce/cart` -- run it in the dev container with reload on save
- `npm test -w @ecommerce/cart` -- run its tests
- `curl localhost:3003/health` (liveness) / `curl localhost:3003/ready` (can reach the database)
- `docker build --build-arg SERVICE=cart -t ecommerce/cart .` -- build its image

Code shared with other services belongs in `packages/shared/`, not here.
