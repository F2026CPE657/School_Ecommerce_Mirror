# Shopping Cart service
Capability thread: **Shopping Cart**. Holds each user's cart: add, update, and remove items.

Package `@ecommerce/cart`. Same shape as every service:

- `src/app.ts` -- `createApp(db, options)` builds the Express app. Add routes between the health router and the 404 handler. Dependencies are injected so tests can stub them (see `@ecommerce/shared/testing`).
- `src/server.ts` -- starts the app. Default port **3003** in the dev container; `3000` inside its container.
- `test/` -- Vitest tests.

## Endpoints
Per the [Cart Service ICD v1.2](../../docs/icd/cart-service.md) (§4, §5.1, §5.4) and its [OpenAPI document](../../docs/openapi/cart-service.yaml). Clients reach `/cart` through the API Gateway (`http://localhost:8080` in the integration deployment; HTTPS only when the Gateway has `TLS_CERT_PATH`/`TLS_KEY_PATH`), which also applies the per-source-IP rate limit (`429 RATE_LIMITED`, one budget across all routed public endpoints) and exposes `X-Cart-Session-Token` to browsers via CORS. Every `/cart/*` request acts on one cart, resolved by `src/identity.ts` (ICD §4): a registered user's (`Authorization: Bearer <access token>`) or a guest's (`X-Cart-Session-Token: <token>`). With neither header, the request creates a guest cart and returns its token in the `X-Cart-Session-Token` response header; the client must send it from then on. An unknown, lapsed, or no-longer-active guest token gets a new cart and token the same way. A guest cart lasts until it has gone `GUEST_CART_TTL_SECONDS` (default 86400 s, one day) without being used: every request that resolves it (any `/cart` endpoint or CART-INT-01) resets its `expires_at` to `GUEST_CART_TTL_SECONDS` from now, and a token presented after that marks the cart `EXPIRED` (and, on `/cart`, gets a new cart and token). `GET /cart`, `PATCH` and `DELETE` create the cart when they resolve it, so a new guest's token comes back even if the request then fails (e.g. `403` for an item id); `POST /cart/items` creates it only together with its first line.

| Method & path | ICD | Success | Code |
|---|---|---|---|
| `GET /cart` | CART-EXT-01 | `200` cart | `src/carts.ts` |
| `POST /cart/items` | CART-EXT-02 | `201` cart | `src/carts.ts` |
| `PATCH /cart/items/{itemId}` | CART-EXT-03 | `200` cart | `src/carts.ts` |
| `DELETE /cart/items/{itemId}` | CART-EXT-04 | `200` cart | `src/carts.ts` |
| `GET /internal/carts/current` | CART-INT-01 | `200` cart (no `itemCount`) | `src/internal.ts` |

Every `/cart` endpoint answers with the whole cart (ICD Table 6-1): `cartId`, `status`, `items` (`id`, `productId`, `name`, `quantity`, `unitPriceSnapshot`, `lineTotal`), `subtotal`, and `itemCount`. Adding an item validates the product, price, and stock before writing anything, and creates the cart (and a guest's token) in the same transaction as the line, so a rejected add leaves no cart behind and returns no token. `PATCH`/`DELETE` of an item that isn't in the acting cart (another cart's, nonexistent, or a malformed id) gets the same `403 FORBIDDEN`; `PATCH` of an item whose product has left the catalog gets `404 PRODUCT_NOT_FOUND`.

CART-INT-01 is Checkout's pre-authorization read: it needs `X-Internal-Key` plus the customer's forwarded `Authorization` and/or `X-Cart-Session-Token`, resolves the cart exactly as `/cart` does but never creates one (`404 CART_NOT_FOUND` when no ACTIVE cart resolves, including when no credential is forwarded), and re-checks every line against Product Search: lines over the current stock, or whose product is gone, give `409 INSUFFICIENT_INVENTORY` with `details.productIds`; Product Search unreachable gives `502 DEPENDENCY_UNAVAILABLE`. CART-INT-02 (clearing the cart) has no route: Checkout does it inside its order transaction (ICD §5.4).

Access tokens are verified locally by the shared RS256 verifier in `packages/shared` with the Auth Service's public key (`JWT_PUBLIC_KEY`, SDD §4.5.2); any missing, invalid, or expired token on a request that sends an `Authorization` header gets `401 UNAUTHORIZED` (SDD §5.4). `/internal/*` requires `X-Internal-Key: <INTERNAL_API_KEY>` (missing or wrong: `401 UNAUTHORIZED`, "A valid X-Internal-Key header is required.", checked before anything else); the API Gateway doesn't route it (`404 RESOURCE_NOT_FOUND`), so it is only reachable on the internal network. Adding or adjusting an item, and CART-INT-01, check the product and its stock through the Product Search Service's PCAT-INT-01 (`src/catalog.ts`), sending `X-Internal-Key` and no customer credential; if that service is unreachable the request gets `502 DEPENDENCY_UNAVAILABLE`.

Guest-cart merge at login (ICD §4.1, FR-3.12; `src/merge.ts`): when a request to any `/cart` endpoint or CART-INT-01 carries both a valid access token and an `X-Cart-Session-Token` that resolves an ACTIVE, unexpired guest cart, that cart is merged into the user's before the request is handled, and the response carries `merge: {"merged": true, "adjustedProductIds": [...]}`. Every guest product's current `inventoryCount` is fetched from PCAT-INT-01 first; then one transaction locks both carts (`SELECT … FOR UPDATE`, in id order), re-checks the guest cart is still ACTIVE, creates the user's cart if they have none (also on CART-INT-01), and for each guest line adds its quantity to the user's line for that product (keeping the user line's snapshots) or inserts it (with the guest line's snapshots), capping the sum at current inventory. A product whose quantity was capped, or that was dropped (zero stock or gone from the catalog — including a user line for the same product, whose capped sum is then 0), is listed in `adjustedProductIds`, in the guest cart's line order. The guest cart becomes `MERGED` and its lines are deleted, so a repeated request (or a concurrent one, which waits on the lock) merges nothing and has no `merge` object. If Product Search is unreachable the request gets `502 DEPENDENCY_UNAVAILABLE` and neither cart changes; any other failure rolls the merge back. A guest token that is unknown, lapsed (marked `EXPIRED`), or no longer ACTIVE is ignored. On `GET /cart`, `PATCH`, `DELETE` and CART-INT-01 the merge commits in its own transaction before the rest of the request, so it stands even if the request then fails (e.g. `403` for the item id, or CART-INT-01's `409`). On `POST /cart/items` the product and the merge's inventory are fetched first; the merge then runs inside the add's transaction, so the add sees the merged quantities and a rejected add (e.g. `409` because the merged line plus the new quantity exceeds stock) undoes the merge too, which then happens on the next request.

The service owns the `cart` schema (Cart ICD §5.2): `carts` (`status` ACTIVE, CONVERTED, MERGED, or EXPIRED; `user_id` a UUID; guest carts by `session_token_hash` + `expires_at`) and `cart_items` (unique on `cart_id, product_id`; the name snapshot is `product_name_snapshot`, returned as `name`). They are created by its migrations in `migrations/` (`001_create_cart_tables`), which the service applies itself at startup before it listens (versions in `cart.schema_migrations`); `npm run db:migrate` applies them on demand. The only other writer is Checkout's order transaction (`cart.carts`, `cart.cart_items`).

## Configuration
| Variable | Default | |
|---|---|---|
| `CART_DB_URL` | unset | The service's own connection string; when unset, the `PG*` variables are used. Either way `search_path` is set to `cart`. |
| `PGHOST`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` | required unless `CART_DB_URL` is set | Database connection (`PGPORT` defaults to 5432). The dev container gets them from `.devcontainer/.env`. |
| `JWT_PUBLIC_KEY` | required | The Auth Service's PEM public key (literal `\n` escapes allowed), for verifying customer access tokens. |
| `INTERNAL_API_KEY` | required | The shared `X-Internal-Key`: required on `/internal/*`, and sent to Product Search's PCAT-INT-01. Must match the other services'. |
| `PRODUCT_SEARCH_URL` | `http://localhost:3002` | Where PCAT-INT-01 lives |
| `GUEST_CART_TTL_SECONDS` | `86400` | How long an unused guest cart stays active (FR-3.6); the window restarts on every use. A positive whole number of seconds; anything else stops the service at startup. |
| `PORT` | `3003` | Listening port (`3000` in its container). |

The service refuses to start without a required variable. `npm run keys:generate` writes `JWT_PUBLIC_KEY` and `INTERNAL_API_KEY` to `services/cart/.env`; the integration deployment sets all of them (`.devcontainer/docker-compose.yml`).

## Trying it out
Cart needs Product Search running too: it checks products and stock through Product Search when you add or change an item. To act as a registered user you also need the Auth Service, which issues the access tokens.

### Setup (once)
1. `npm run keys:generate` -- writes the shared JWT key pair and `INTERNAL_API_KEY` into `services/auth/.env`, `services/cart/.env`, and `services/product-search/.env` (the same values in each, or adding items gets `502` and user tokens get `401`).
2. `npm run db:reset` -- loads the cart tables and sample products into `devdb`. Re-run it any time to start over.

### Start the services
In three terminals, from the repo root:
```bash
npm run dev:search
```
```bash
npm run dev:cart
```
```bash
npm run dev:auth
```

### Send requests
Use a third terminal, and run every block below in that same terminal: each block uses variables set by the ones before it. Add `-i` to any `curl` to see the status code and headers.

Sample product IDs (from Product Search's `002_sample_catalog` migration): cheddar is $4.99 with 40 in stock, bananas are $0.69 with 150 in stock, and strawberries are out of stock.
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

Add 2 cheddar (`201`, answered with the whole cart), then 3 more. The second add updates the same line item to a quantity of 5 instead of adding a second one:
```bash
ITEM=$(curl -s "${GUEST[@]}" localhost:3003/cart/items -d "{\"productId\":\"$CHEDDAR\",\"quantity\":2}" \
  | jq -r --arg p "$CHEDDAR" '.items[] | select(.productId == $p) | .id')
curl -s "${GUEST[@]}" localhost:3003/cart/items -d "{\"productId\":\"$CHEDDAR\",\"quantity\":3}" | jq
```

Add bananas, then view the cart, with its `subtotal` and `itemCount` (total quantity):
```bash
curl -s "${GUEST[@]}" localhost:3003/cart/items -d "{\"productId\":\"$BANANAS\",\"quantity\":3}" | jq
curl -s "${GUEST[@]}" localhost:3003/cart | jq
```

Change the cheddar's quantity to 1 (`200`, the updated cart):
```bash
curl -s "${GUEST[@]}" -X PATCH localhost:3003/cart/items/$ITEM -d '{"quantity":1}' | jq
```

Remove it (`200`, the cart without that line):
```bash
curl -s "${GUEST[@]}" -X DELETE localhost:3003/cart/items/$ITEM | jq
```

#### As a registered user
Register and log in with the Auth Service (port 3001) to get an RS256 access token; its `sub` is the user's ID. A user's cart persists: the same user always gets the same cart.
```bash
login() {
  curl -s localhost:3001/auth/register -H 'Content-Type: application/json' \
    -d "{\"email\":\"$1\",\"password\":\"Str0ng!Pw\",\"displayName\":\"Test\"}" >/dev/null
  curl -s localhost:3001/auth/login -H 'Content-Type: application/json' \
    -d "{\"email\":\"$1\",\"password\":\"Str0ng!Pw\"}" | jq -r .accessToken
}
ALICE=(-H "Authorization: Bearer $(login alice@example.com)" -H 'Content-Type: application/json')

USER_ITEM=$(curl -s "${ALICE[@]}" localhost:3003/cart/items -d "{\"productId\":\"$CHEDDAR\",\"quantity\":2}" | jq -r '.items[0].id')
curl -s "${ALICE[@]}" localhost:3003/cart | jq
```

Another user can't touch Alice's items. Both of these get `403 FORBIDDEN`:
```bash
BOB=(-H "Authorization: Bearer $(login bob@example.com)" -H 'Content-Type: application/json')

curl -s "${BOB[@]}" -X PATCH localhost:3003/cart/items/$USER_ITEM -d '{"quantity":5}' | jq
curl -s "${BOB[@]}" -X DELETE localhost:3003/cart/items/$USER_ITEM | jq
```

Access tokens last 15 minutes; after that, run `login` again.

#### As the Checkout Service (`/internal/*`)
Send the `X-Internal-Key` from `services/cart/.env` together with the customer's own credential, and read the cart the way Checkout does (CART-INT-01). Each line is re-checked against Product Search's current stock:
```bash
SERVICE=(-H "X-Internal-Key: $(grep '^INTERNAL_API_KEY=' services/cart/.env | cut -d= -f2-)")

curl -s "${SERVICE[@]}" "${ALICE[@]}" localhost:3003/internal/carts/current | jq
curl -s "${SERVICE[@]}" "${GUEST[@]}" localhost:3003/internal/carts/current | jq
curl -s "${SERVICE[@]}" localhost:3003/internal/carts/current | jq   # no customer credential: 404 CART_NOT_FOUND
```

#### Errors to try
| Request | Expect |
|---|---|
| `curl -s "${GUEST[@]}" localhost:3003/cart/items -d "{\"productId\":\"$STRAWBERRIES\",\"quantity\":1}"` | `409 INSUFFICIENT_INVENTORY` (out of stock) |
| `curl -s "${GUEST[@]}" localhost:3003/cart/items -d "{\"productId\":\"$CHEDDAR\",\"quantity\":41}"` | `409`, with `details.available: 40` |
| `curl -s "${GUEST[@]}" localhost:3003/cart/items -d "{\"productId\":\"$CHEDDAR\",\"quantity\":0}"` | `400 VALIDATION_ERROR` on `quantity` |
| `curl -s "${GUEST[@]}" localhost:3003/cart/items -d '{"productId":"00000000-0000-4000-b000-000000000099","quantity":1}'` | `404 PRODUCT_NOT_FOUND` |
| `curl -s "${GUEST[@]}" -X DELETE localhost:3003/cart/items/00000000-0000-4000-b000-000000000099` | `403 FORBIDDEN` (the same answer as for another cart's item, or a malformed id) |
| `curl -s -H 'Authorization: Bearer garbage' localhost:3003/cart` | `401 UNAUTHORIZED` |
| `curl -s "${ALICE[@]}" localhost:3003/internal/carts/current` | `401 UNAUTHORIZED` (no `X-Internal-Key`) |
| Stop Product Search (Ctrl+C in its terminal), then add an item | `502 DEPENDENCY_UNAVAILABLE` |

#### Through the API Gateway
The blocks above talk to Cart directly on port 3003. In the integration deployment (`npm run integrate`) only the Gateway is published, at `http://localhost:8080`, and it routes `/api/cart` to Cart's `/cart`: use the same requests with `localhost:8080/api` in place of `localhost:3003` (and `localhost:8080/api/auth/...` for `login`). `/internal/carts/current` is not routed there (`404 RESOURCE_NOT_FOUND`), and more than `RATE_LIMIT_MAX` (default 100) requests per minute from one IP, across all routed endpoints, get `429 RATE_LIMITED`.
```bash
curl -si localhost:8080/api/cart | grep -i x-cart-session-token
```

#### Looking at the data
```bash
psql -c "SELECT id, user_id, status, expires_at FROM carts ORDER BY created_at"
psql -c "SELECT cart_id, product_name_snapshot, quantity, unit_price_snapshot FROM cart_items"
```

#### Troubleshooting
- **`400 productId must be a UUID`** -- `$CHEDDAR` (or another variable) isn't set in this terminal. Check with `echo "[$CHEDDAR]"`. Variables only last for the terminal they were set in.
- **`502 DEPENDENCY_UNAVAILABLE`** -- Product Search isn't running, or `services/cart/.env` and `services/product-search/.env` have different `INTERNAL_API_KEY` values (delete the mismatched line and re-run `npm run keys:generate`).
- **`401` with a user token** -- the token expired (run `login` again), or `JWT_PUBLIC_KEY` in `services/cart/.env` isn't the public half of the key pair in `services/auth/.env`. Restart Cart after editing `.env`.
- **Cart exits at startup with "... is not set"** -- run `npm run keys:generate` (keys) or check `.devcontainer/.env` (`PG*`).

## Commands (from the repo root)
- `npm run dev -w @ecommerce/cart` -- run it in the dev container with reload on save
- `npm test -w @ecommerce/cart` -- run its tests
- `curl localhost:3003/health` (liveness) / `curl localhost:3003/ready` (can reach the database)
- `docker build --build-arg SERVICE=cart -t ecommerce/cart .` -- build its image

Code shared with other services belongs in `packages/shared/`, not here.
