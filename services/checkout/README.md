# Checkout service
Capability thread: **Checkout**. Turns a cart into an order through a multi-step checkout, then serves order history and tracking.

Package `@ecommerce/checkout`. Same shape as every service:

- `src/app.ts` -- `createApp(db, options)` builds the Express app. The database and every external dependency (payment gateway, address validation, Auth Service, email) are injected so tests can stub them.
- `src/server.ts` -- starts the app. Default port **3004** in the dev container; `3000` inside its container.
- `test/` -- Vitest tests.

Implements the FreshCart Checkout/Order Service OpenAPI contract (ICD v1.0 §5.1, CHK-EXT-01..08). Every route handler starts with a comment naming its ICD interface and the SRS requirements it implements, and the rules inside are commented with the requirement or test case they satisfy (e.g. `// FR-4.12, TC-CHK-012: ...`).

## Endpoints
| Method & path | ICD | Requirements | Code |
|---|---|---|---|
| `POST /checkout/address` | CHK-EXT-01 | FR-3.7, FR-4.1–4.4 | `src/checkout.ts` |
| `GET /checkout/payment-methods` | CHK-EXT-02 | FR-4.5 | `src/checkout.ts` |
| `POST /checkout/payment-method` | CHK-EXT-03 | FR-4.1, FR-4.5 | `src/checkout.ts` |
| `GET /checkout/summary` | CHK-EXT-04 | FR-4.1, FR-4.7 | `src/checkout.ts` |
| `POST /checkout/confirm` | CHK-EXT-05 | FR-1.15, FR-3.7–3.10, FR-4.6, FR-4.8, FR-4.9, FR-4.12 | `src/checkout.ts` |
| `GET /orders` | CHK-EXT-06 | FR-1.15, FR-1.16 | `src/orders.ts` |
| `GET /orders/{orderId}` | CHK-EXT-07 | FR-1.16 | `src/orders.ts` |
| `GET /orders/{orderId}/status` | CHK-EXT-08 | FR-4.10, FR-4.11 | `src/orders.ts` |

**Who's calling (ICD §4.1).** `/checkout/*` accepts a registered user (`Authorization: Bearer <access token>`) or a guest (`X-Cart-Session-Token`, the token the Cart Service issued). If both are sent, the bearer token wins. Checkout never creates a cart, so an unknown or expired guest token gets `401`. `/orders/*` requires a bearer token.

**Step order (ICD §4.2).** address → payment-method → summary → confirm. A step called too early gets `409 CHECKOUT_STEP_OUT_OF_ORDER` with `details.requiredStep`. Re-submitting an earlier step clears the later ones. A session expires `CHECKOUT_SESSION_TTL_SECONDS` after its last completed step (`410`); start again at the address step.

**Placing the order (ICD §4.3).** `POST /checkout/confirm` runs in one database transaction:
1. Lock and read the cart (CART-INT-01).
2. Check the summary is still what the customer reviewed (`409 SUMMARY_STALE` otherwise).
3. Decrement inventory (PCAT-INT-02; `409 INSUFFICIENT_INVENTORY` if any item is short).
4. Write the order, its items, and its address snapshot.
5. Authorize payment.
6. Record the payment.
7. Clear the cart (CART-INT-02).
8. Commit.

Any failure rolls all of it back. The confirmation email goes out only after commit, and an email failure never fails the order. The cart and inventory steps are SQL on the shared database rather than calls to Cart's `/internal/carts/*` HTTP endpoints, because an HTTP call can't join the transaction.

**Idempotency (ICD §9.6).** `Idempotency-Key` (a UUID v4) is required. A retry with the same key, body, and caller within 24 hours returns the original `201` with `Idempotent-Replayed: true`, without placing a second order. The same key with a different body or caller gets `409 IDEMPOTENCY_KEY_REUSED`.

**Errors.** Every error is `{ "error": { "code", "message", "details" } }` (ICD Table 7-1). A database outage is `503 SERVICE_UNAVAILABLE`; anything unexpected is `500 INTERNAL_ERROR` with no internals. `429 RATE_LIMITED` and TLS are the Routing Layer's job, not this service's.

## Stubs for external services
These are stand-ins until real vendor adapters exist. Each sits behind an interface in `src/integrations/`, so replacing it doesn't touch the routes.

| Dependency | Interface | What runs today |
|---|---|---|
| Payment Gateway (ICD §5.6) | `PaymentGateway` | `createStubPaymentGateway()`, wrapped in `withResilience()` (timeout + circuit breaker). No network calls; no money moves. |
| Address validation (ICD §5.7) | `AddressValidator` | `createStubAddressValidator()` |
| Email (FR-4.9) | `Notifier` | `consoleNotifier`: logs the email |
| Auth Service saved addresses (AUTH-INT-01) | `AddressBook` | **Real**: `httpAddressBook(AUTH_URL)`, forwarding the user's own token |

The **stub payment gateway** picks its answer from the payment token's text (from `test_data/25_test_inputs_payment_gateway_mock.csv`):

| Token contains | Payment step | Confirm |
|---|---|---|
| `invalid` | `422 PAYMENT_TOKEN_INVALID` | -- |
| `unavailable` | `502 PAYMENT_GATEWAY_UNAVAILABLE` | `502` |
| `decline_insufficient_funds` / `decline_expired` / `decline_do_not_honor` / `decline` | OK | `402 PAYMENT_DECLINED`, category `INSUFFICIENT_FUNDS` / `CARD_EXPIRED` / `DO_NOT_HONOR` / `OTHER` |
| `timeout` | OK | `504 PAYMENT_GATEWAY_TIMEOUT` after `PAYMENT_GATEWAY_TIMEOUT_MS` |
| `mastercard` | OK, Mastercard ending 5454 | authorized |
| anything else (e.g. `tok_visa`) | OK, Visa ending 4242 | authorized |

The **stub address validator** treats a `line1` containing `Unreachable` as an outage (the step succeeds with `addressValidation: UNVERIFIED`) and one containing `Undeliverable` as `422 ADDRESS_UNDELIVERABLE`. Otherwise it upper-cases the region and postal code, answering `NORMALIZED` if that changed anything and `VERIFIED` if not.

## Configuration
| Variable | Default | |
|---|---|---|
| `JWT_PUBLIC_KEY` | unset | PEM public key for the Auth Service's RS256 access tokens. When set, only RS256 tokens with `iss: freshcart-auth-service` and `token_type: access` are accepted. |
| `JWT_SECRET` | unset | Used only when `JWT_PUBLIC_KEY` is unset: HS256 secret, matching the Cart Service's dev setup. With neither set, every bearer token gets `401` (guests still work). |
| `AUTH_URL` | `http://localhost:3001` | Where AUTH-INT-01 lives |
| `CHECKOUT_SESSION_TTL_SECONDS` | `1800` | |
| `PAYMENT_METHODS_ENABLED` | `CARD,DIGITAL_WALLET` | |
| `TAX_RATE` | `0.08` | Fraction of the subtotal, rounded half-up to the cent |
| `SHIPPING_FEE` | `5.00` | Flat fee per order |
| `STORE_CURRENCY` | `USD` | |
| `PAYMENT_GATEWAY_TIMEOUT_MS` | `10000` | |
| `ADDRESS_VALIDATION_TIMEOUT_MS` | `3000` | |

A malformed value stops the service at startup. The tables are `checkout_sessions`, `orders`, `order_items`, `order_status_history`, `payments`, and `idempotency_keys` in `.devcontainer/initdb.sql`; checkout also reads and updates `carts`, `cart_items`, and `products` inside the order transaction.

## Trying it out
Needs only Checkout and the database (Cart is handy for filling a cart, but you can also use the sample data directly).

1. `npm run db:reset` -- loads the checkout tables into `devdb`.
2. Create `services/checkout/.env` with `JWT_SECRET=dev-secret` (the same secret as `services/cart/.env`), then `npm run dev:checkout`.
3. Fill a cart through the Cart Service (see `services/cart/README.md`), keeping its `$TOKEN` (guest) or `$USER42` (registered). Then, for a guest:

```bash
G=(-H "X-Cart-Session-Token: $TOKEN" -H 'Content-Type: application/json')
curl -s "${G[@]}" localhost:3004/checkout/address -d '{"address":{"line1":"12 Orchard Lane","city":"Springfield","region":"IL","postalCode":"62704","country":"US"},"contactEmail":"guest@example.com"}' | jq
curl -s "${G[@]}" localhost:3004/checkout/payment-method -d '{"method":"CARD","paymentToken":"tok_visa"}' | jq
SV=$(curl -s "${G[@]}" localhost:3004/checkout/summary | jq -r .summaryVersion)
curl -si "${G[@]}" -H "Idempotency-Key: $(node -e 'console.log(crypto.randomUUID())')" localhost:3004/checkout/confirm -d "{\"summaryVersion\":\"$SV\"}"
```

Use `tok_decline_insufficient_funds` or `tok_timeout` as the payment token to see a declined or timed-out payment roll back.

## For registered USER42:
curl -s "${USER42[@]}" localhost:3004/checkout/address -d '{"address":{"line1":"12 Orchard Lane","city":"Springfield","region":"IL","postalCode":"62704","country":"US"},"contactEmail":"guest@example.com"}' | jq
curl -s "${USER42[@]}" localhost:3004/checkout/payment-method -d '{"method":"CARD","paymentToken":"tok_visa"}' | jq
SV=$(curl -s "${USER42[@]}" localhost:3004/checkout/summary | jq -r .summaryVersion)
curl -si "${G[@]}" -H "Idempotency-Key: $(node -e 'console.log(crypto.randomUUID())')" localhost:3004/checkout/confirm -d "{\"summaryVersion\":\"$SV\"}"

## Fetching order
curl -s "${USER42[@]}" localhost:3004/orders | jq                  # order history
curl -s "${USER42[@]}" localhost:3004/orders/$ORDER | jq           # full detail, with statusHistory
curl -s "${USER42[@]}" localhost:3004/orders/$ORDER/status | jq    # just the current status


## Tests
`npm test -w @ecommerce/checkout`. The database tests run the real SQL from `initdb.sql` against [PGlite](https://pglite.dev) (PostgreSQL compiled to WebAssembly, in-process), so they need no Postgres server. Test names cite the STP test case they cover (e.g. `TC-CHK-012`).

| File | Covers |
|---|---|
| `test/checkout.test.ts` | Steps 1–3: identification, address validation, step order, expiry, payment-method handling |
| `test/confirm.test.ts` | Order placement, every rollback path, idempotency |
| `test/orders.test.ts` | Order history, detail, status, ownership (IDOR) |
| `test/units.test.ts` | Money math, config parsing, gateway timeout/circuit breaker, AUTH-INT-01 client |
| `test/app.test.ts` | Health endpoints, error envelope |

## Commands (from the repo root)
- `npm run dev -w @ecommerce/checkout` -- run it in the dev container with reload on save
- `npm test -w @ecommerce/checkout` -- run its tests
- `curl localhost:3004/health` (liveness) / `curl localhost:3004/ready` (can reach the database)
- `docker build --build-arg SERVICE=checkout -t ecommerce/checkout .` -- build its image

Code shared with other services belongs in `packages/shared/`, not here.
