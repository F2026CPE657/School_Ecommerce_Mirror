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
| `JWT_PUBLIC_KEY` | unset | The Auth Service's RSA public key (PEM; `\n` escapes are fine). When set, access tokens must be the Auth Service's RS256 tokens (issuer `freshcart-auth-service`, `token_type: "access"`), and `JWT_SECRET` is ignored. The check is the shared `verifyAccessToken`, the same as Checkout's. |
| `JWT_SECRET` | unset | HS256 secret for access tokens, for development without the Auth Service's keys. With neither this nor `JWT_PUBLIC_KEY`, every `Authorization` header on `/cart/*` gets `401` (guests still work). |
| `SERVICE_JWT_SECRET` | unset | HS256 secret for service tokens, both Checkout's to `/internal/*` and the ones Cart sends Product Search (as `X-Service-Token`, through the shared service client, which also retries and has a circuit breaker). Must match Product Search's. Unset: every `/internal/*` request gets `401`, and adding or adjusting items gets `502` (Product Search rejects the lookup). |

The integration deployment (`.devcontainer/docker-compose.yml`) and the Kubernetes deployment (`k8s/`) set these.

## Trying it out
Cart needs Product Search running too: it checks products and stock through Product Search when you add or change an item.

### Setup (once)
1. Create `services/product-search/.env`:
   ```
   SERVICE_JWT_SECRET=dev-service-secret
   ```
2. Create `services/cart/.env`:
   ```
   SERVICE_JWT_SECRET=dev-service-secret
   JWT_SECRET=dev-secret
   PRODUCT_SEARCH_URL=http://localhost:3002
   ```
   `SERVICE_JWT_SECRET` must match in both files, or adding items gets `502`.
3. `npm run db:reset` -- loads the cart tables and sample products into `devdb`. Re-run it any time to start over.

### Start the services
In two terminals, from the repo root:
```bash
npm run dev:search
```
```bash
npm run dev:cart
```

### Send requests
Use a third terminal, and run every block below in that same terminal: each block uses variables set by the ones before it. Add `-i` to any `curl` to see the status code and headers.

Sample product IDs (from `initdb.sql`): cheddar is $4.99 with 40 in stock, bananas are $0.69 with 150 in stock, and strawberries are out of stock.
```bash
CHEDDAR=00000000-0000-4000-b000-000000000008
BANANAS=00000000-0000-4000-b000-000000000001
STRAWBERRIES=00000000-0000-4000-b000-000000000003
```

#### As a guest
The first request has no credentials, so it creates a guest cart and returns its token in the `X-Cart-Session-Token` header. Save it, and send it on every request after that:
```bash
TOKEN=$(curl -si localhost:3003/cart | grep -i x-cart-session-token | cut -d' ' -f2 | tr -d '\r')
GUEST=(-H "X-Cart-Session-Token: $TOKEN" -H 'Content-Type: application/json')
echo "$TOKEN"
```

Add 2 cheddar (`201`), then 3 more. The second add updates the same line item to a quantity of 5 instead of adding a second one:
```bash
ITEM=$(curl -s "${GUEST[@]}" localhost:3003/cart/items -d "{\"productId\":\"$CHEDDAR\",\"quantity\":2}" | jq -r .id)
curl -s "${GUEST[@]}" localhost:3003/cart/items -d "{\"productId\":\"$CHEDDAR\",\"quantity\":3}" | jq
```

Add bananas, then view the cart, with its `subtotal` and `itemCount` (total quantity):
```bash
curl -s "${GUEST[@]}" localhost:3003/cart/items -d "{\"productId\":\"$BANANAS\",\"quantity\":3}" | jq
curl -s "${GUEST[@]}" localhost:3003/cart | jq
```

Change the cheddar's quantity to 1 (`200`):
```bash
curl -s "${GUEST[@]}" -X PATCH localhost:3003/cart/items/$ITEM -d '{"quantity":1}' | jq
```

Remove it (`204`, no body), then check that it's gone:
```bash
curl -si "${GUEST[@]}" -X DELETE localhost:3003/cart/items/$ITEM
curl -s "${GUEST[@]}" localhost:3003/cart | jq
```

#### As a registered user
With `JWT_SECRET` set and no `JWT_PUBLIC_KEY` (as in step 2 above), you can sign an access token yourself instead of logging in through the Auth Service. The token's `sub` is the user's ID. A user's cart persists: the same token always gets the same cart.
```bash
USER42_TOKEN=$(node -e 'console.log(require("jsonwebtoken").sign({sub:"42"},"dev-secret"))')
USER42=(-H "Authorization: Bearer $USER42_TOKEN" -H 'Content-Type: application/json')

USER_ITEM=$(curl -s "${USER42[@]}" localhost:3003/cart/items -d "{\"productId\":\"$CHEDDAR\",\"quantity\":2}" | jq -r .id)
curl -s "${USER42[@]}" localhost:3003/cart | jq
```

Another user can't touch user 42's items. Both of these get `403 FORBIDDEN`:
```bash
USER43_TOKEN=$(node -e 'console.log(require("jsonwebtoken").sign({sub:"43"},"dev-secret"))')
USER43=(-H "Authorization: Bearer $USER43_TOKEN" -H 'Content-Type: application/json')

curl -s "${USER43[@]}" -X PATCH localhost:3003/cart/items/$USER_ITEM -d '{"quantity":5}' | jq
curl -s "${USER43[@]}" -X DELETE localhost:3003/cart/items/$USER_ITEM | jq
```

#### As the Checkout Service (`/internal/*`)
Sign a service token with `SERVICE_JWT_SECRET` and `sub: "checkout"`. Read user 42's cart the way Checkout does, then clear it. Clearing marks the cart `CONVERTED`; a second clear gets `409 CART_ALREADY_CONVERTED`:
```bash
SERVICE_TOKEN=$(node -e 'console.log(require("jsonwebtoken").sign({sub:"checkout"},"dev-service-secret"))')
SERVICE=(-H "Authorization: Bearer $SERVICE_TOKEN")
CART=$(curl -s "${USER42[@]}" localhost:3003/cart | jq -r .cartId)

curl -s "${SERVICE[@]}" localhost:3003/internal/carts/$CART | jq
curl -s "${SERVICE[@]}" -X POST localhost:3003/internal/carts/$CART/clear | jq
curl -s "${SERVICE[@]}" -X POST localhost:3003/internal/carts/$CART/clear | jq
```

After checkout, the user's next `GET /cart` starts a new, empty cart:
```bash
curl -s "${USER42[@]}" localhost:3003/cart | jq
```

#### Errors to try
| Request | Expect |
|---|---|
| `curl -s "${GUEST[@]}" localhost:3003/cart/items -d "{\"productId\":\"$STRAWBERRIES\",\"quantity\":1}"` | `409 INSUFFICIENT_INVENTORY` (out of stock) |
| `curl -s "${GUEST[@]}" localhost:3003/cart/items -d "{\"productId\":\"$CHEDDAR\",\"quantity\":41}"` | `409`, with `details.available: 40` |
| `curl -s "${GUEST[@]}" localhost:3003/cart/items -d "{\"productId\":\"$CHEDDAR\",\"quantity\":0}"` | `400 VALIDATION_ERROR` on `quantity` |
| `curl -s "${GUEST[@]}" localhost:3003/cart/items -d '{"productId":"00000000-0000-4000-b000-000000000099","quantity":1}'` | `404 PRODUCT_NOT_FOUND` |
| `curl -s "${GUEST[@]}" -X DELETE localhost:3003/cart/items/00000000-0000-4000-b000-000000000099` | `404 ITEM_NOT_FOUND` |
| `curl -s -H 'Authorization: Bearer garbage' localhost:3003/cart` | `401 UNAUTHORIZED` |
| `curl -s localhost:3003/internal/carts/$CART` | `401` (no service token) |
| Stop Product Search (Ctrl+C in its terminal), then add an item | `502 DEPENDENCY_UNAVAILABLE` |

#### Looking at the data
```bash
PGPASSWORD=devpassword psql -h postgres -U devuser -d devdb -c "SELECT id, user_id, status, expires_at FROM carts ORDER BY created_at"
PGPASSWORD=devpassword psql -h postgres -U devuser -d devdb -c "SELECT cart_id, name, quantity, unit_price_snapshot FROM cart_items"
```

#### Troubleshooting
- **`400 productId must be a UUID`** -- `$CHEDDAR` (or another variable) isn't set in this terminal. Check with `echo "[$CHEDDAR]"`. Variables only last for the terminal they were set in.
- **`502 DEPENDENCY_UNAVAILABLE`** -- Product Search isn't running, or the two `.env` files have different `SERVICE_JWT_SECRET` values.
- **`401` with a user token** -- `JWT_SECRET` in `services/cart/.env` doesn't match the secret the token was signed with (`dev-secret` above). Restart Cart after editing `.env`.

## Commands (from the repo root)
- `npm run dev -w @ecommerce/cart` -- run it in the dev container with reload on save
- `npm test -w @ecommerce/cart` -- run its tests
- `curl localhost:3003/health` (liveness) / `curl localhost:3003/ready` (can reach the database)
- `docker build --build-arg SERVICE=cart -t ecommerce/cart .` -- build its image

Code shared with other services belongs in `packages/shared/`, not here.
