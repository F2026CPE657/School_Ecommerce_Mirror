# Checkout service
Capability thread: **Checkout**. Turns a cart into an order through a multi-step checkout, then serves order history and tracking.

Package `@ecommerce/checkout`. Same shape as every service:

- `src/app.ts` -- `createApp(db, options)` builds the Express app. The database and every external dependency (payment gateway, Auth Service AUTH-INT-01, Cart Service CART-INT-01, email) are injected so tests can stub them.
- `src/server.ts` -- starts the app. Default port **3004** in the dev container; `3000` inside its container.
- `test/` -- Vitest tests.

Governing spec: **FreshCart Checkout/Order Service ICD v1.2** ([`docs/icd/checkout-order-service.md`](../../docs/icd/checkout-order-service.md); Draft, 2026-10-11; traces to SRS v1.2, SDD v1.2, STP v1.1). "ICD" and bare § and Table numbers below refer to it. Its OpenAPI description is [`docs/openapi/checkout-order-service.yaml`](../../docs/openapi/checkout-order-service.yaml). Every interface it specifies is implemented; see [Conformance to ICD v1.2](#conformance-to-icd-v12).

Traceability: every route handler starts with a header naming its ICD interface, its "Traces to" FRs (SRS v1.2 numbering, from the ICD's Traces To rows), and a plain-English description taken from the ICD. Rules inside are commented with the ICD section and FR they satisfy (e.g. `// FR-4.13, §5.5: ...`). Test names cite FRs and STP test cases, using only the test-case IDs the ICD ties to a specific behaviour. Test-case IDs are from STP v1.1 (`docs/stp.md`); FR numbers are from SRS v1.2 (`docs/srs.md`).

## Endpoints
| Method & path | ICD | Requirements | Code |
|---|---|---|---|
| `POST /checkout/address` | CHK-EXT-01 | FR-3.7, FR-4.1–FR-4.4 | `src/checkout.ts` |
| `GET /checkout/payment-methods` | CHK-EXT-02 | FR-4.5 | `src/checkout.ts` |
| `POST /checkout/payment-method` | CHK-EXT-03 | FR-4.1, FR-4.5, FR-4.6 | `src/checkout.ts` |
| `GET /checkout/summary` | CHK-EXT-04 | FR-4.1, FR-4.9 | `src/checkout.ts` |
| `POST /checkout/confirm` | CHK-EXT-05 | FR-1.19, FR-3.7–FR-3.11, FR-4.7, FR-4.8, FR-4.10–FR-4.13, FR-4.16 | `src/checkout.ts` |
| `GET /orders` | CHK-EXT-06 | FR-1.20 | `src/orders.ts` |
| `GET /orders/{orderId}` | CHK-EXT-07 | FR-1.21 | `src/orders.ts` |
| `GET /orders/{orderId}/status` | CHK-EXT-08 | FR-4.14, FR-4.15 | `src/orders.ts` |
| `POST /internal/orders/{orderId}/status` | CHK-INT-01 | FR-4.14, FR-4.16, FR-4.17 | `src/internal.ts` |

**Who's calling (ICD §4.1).** `/checkout/*` accepts a registered user (`Authorization: Bearer <access token>`) or a guest (`X-Cart-Session-Token`, the token the Cart Service issued). If both are sent, the bearer token wins, and both are forwarded to the Cart Service, which merges the guest cart into the user's cart. Any missing, malformed, or expired access token is `401 UNAUTHORIZED`. The address, summary, and confirm steps read the acting cart from the Cart Service's CART-INT-01 (`GET {CART_URL}/internal/carts/current` with `X-Internal-Key` and the forwarded credentials), outside any transaction, mapped per ICD §5.3: no ACTIVE cart is `401` for a guest and `409 CART_EMPTY` for a registered user; an empty cart is `409 CART_EMPTY`; the Cart Service's availability re-check (FR-3.9) failing is `409 INSUFFICIENT_INVENTORY` with the same `details.productIds`; a `401` from the Cart Service is `401`; an unreachable Cart Service, a timeout, or any other answer is `502 DEPENDENCY_UNAVAILABLE`. Checkout never creates a cart. `GET /checkout/payment-methods` and `POST /checkout/payment-method` only identify the caller (no cart is read); the payment step finds the session the caller opened at the address step (by user id, or by the hash of the guest token). `/orders/*` requires a bearer token.

**Step order (ICD §4.2).** address → payment-method → summary → confirm. A step called too early gets `409 CHECKOUT_STEP_OUT_OF_ORDER` with `details.requiredStep`. Re-submitting an earlier step clears the later ones. A session expires `CHECKOUT_SESSION_TTL_SECONDS` after its last completed step (`410`), and its stored payment token is discarded; start again at the address step.

**Address step (CHK-EXT-01).** Exactly one of `savedAddressId` or `address`. A guest must send `contactEmail` and may not use `savedAddressId` (`400 VALIDATION_ERROR`); a registered user's `contactEmail` is ignored and the token's email is used. Addresses are checked locally with format rules only (no external validation service). A saved address comes from the Auth Service (AUTH-INT-01): its `403` is passed through, and an unreachable Auth Service is `502 DEPENDENCY_UNAVAILABLE`. The saved address's id is kept on the session and copied into the order's address snapshot (`order_shipping_addresses.source_address_id`).

**Placing the order (ICD §4.3).** `POST /checkout/confirm`:
1. Before any transaction: read the acting cart through CART-INT-01 (which re-checks availability), find the caller's REVIEWED session (`410` if it expired, discarding its token), and check the summary is still what the customer reviewed (`409 SUMMARY_STALE` otherwise).
2. Still before any transaction: **authorize payment** keyed by the checkout attempt key `sha256(checkoutId + Idempotency-Key)`. A decline (`402`), an invalid token (`422`), or an unreachable gateway (`502`) ends the request with nothing changed and nothing to void; a timeout is voided with the same key and answers `504`.
3. One short database transaction, with no network call inside it: lock the cart row (must still be ACTIVE and unchanged; `409 CART_ALREADY_CONVERTED` otherwise), decrement inventory in ascending product order (§5.5; `409 INSUFFICIENT_INVENTORY` if stock was taken meanwhile), write the address snapshot, the order, its items, the AUTHORIZED payment and the first status-history entry, clear the cart (CART-INT-02: `UPDATE ... WHERE status = 'ACTIVE'`, `409 CART_ALREADY_CONVERTED` if no row changed), mark the session CONFIRMED, store the `201` for idempotency, and commit.
4. If the transaction fails for any reason it is rolled back, and only then is the authorization voided with the same checkout attempt key; a failed void is only logged. A concurrent confirmation with the *same* Idempotency-Key gets the first one's replayed `201` and voids nothing (the gateway gave both the same authorization).
5. After commit, `ORDER_CONFIRMATION` is sent to the order's contact email through the notifier; an email failure never fails the order.

**Order status updates (CHK-INT-01, ICD §5.9).** `POST /internal/orders/{orderId}/status` with body `{"newStatus", "reason"?}`, for fulfilment tooling only (the API Gateway never routes `/internal/*`). It needs `X-Internal-Key` and nothing else (`401` with "A valid X-Internal-Key header is required." otherwise, checked before the body is parsed). A malformed orderId, or a `newStatus` other than PROCESSING, SHIPPED, DELIVERED, or CANCELLED (PLACED included), or a `reason` over 500 characters is `400 VALIDATION_ERROR`; an unknown order is `404 ORDER_NOT_FOUND`; a transition Table 6-6 does not allow is `409 INVALID_STATUS_TRANSITION` (details `currentStatus`, `newStatus`). For CANCELLED the authorization is voided first, by order id and gateway reference, outside any transaction; if the gateway refuses the void or can't be reached that is `502 PAYMENT_GATEWAY_UNAVAILABLE`, a timeout `504 PAYMENT_GATEWAY_TIMEOUT`, and nothing changes. Then one transaction locks the order, re-checks the transition, updates `status` and `updated_at`, appends the history row (from, to, reason), and for a cancellation sets the payment VOIDED and restores inventory in ascending product order. After commit `ORDER_STATUS_CHANGED` goes to the order's contact email. The `200` body is `{orderId, status, previousStatus, updatedAt}`. Known limitation (ICD §5.9): because the void comes before the transaction, a cancellation that loses the order lock to a concurrent SHIPPED transition gets `409` and changes nothing in the database, but the authorization has already been voided at the gateway; harmless with the stub, while a real gateway would need re-authorization or reconciliation.

**Payment gateway timing (ICD §8).** Every gateway call is timed: the time is logged and returned as `Server-Timing: gateway;dur=<ms>` (summed over the request's calls), so gateway time can be subtracted when measuring the 2-second checkout target. The header is on every response for which a gateway call was made, success or error: the payment step once `describeToken` has run, confirm once `authorize` has run (including the void after a timeout or a rolled-back transaction; not on an idempotent replay), and CHK-INT-01 only for a CANCELLED transition. The API Gateway passes it through.

**Idempotency (ICD §9.6).** `Idempotency-Key` (a UUID v4) is required, and is checked first: a missing or malformed key is `400 VALIDATION_ERROR` even if the credential is also missing (ICD §5.1.1 gives the full order of checks). Only a successful `201` is stored. A retry with the same key, body, and caller within 24 hours returns the original `201` with `Idempotent-Replayed: true`, without placing a second order. The same key with a different body or caller gets `409 IDEMPOTENCY_KEY_REUSED`. A failed attempt stores nothing, so a retry after it is processed afresh.

**Orders (CHK-EXT-06..08).** Owner only: a malformed order id, a missing order, and someone else's order all get the same `403 FORBIDDEN`.

**Errors.** Every error is `{ "error": { "code", "message", "details" } }` (ICD §7, Table 7-1); `details` is always present (`{}` when empty), and a `400 VALIDATION_ERROR` about one field names it in `details.field`. Errors are rendered by the shared `errorHandler` in `@ecommerce/shared`: a body that isn't valid JSON is `400 VALIDATION_ERROR`; a body field the endpoint doesn't define is `400 VALIDATION_ERROR`; a database outage is `503 SERVICE_UNAVAILABLE`; an unknown route is `404 RESOURCE_NOT_FOUND`; anything unexpected is `500 INTERNAL_ERROR` with no internals.

**API Gateway.** Clients reach `/checkout/*` and `/orders/*` through the API Gateway, which never routes `/internal/*` (it answers `404`). TLS and `429 RATE_LIMITED` are Gateway controls, not this service's: the Gateway serves HTTPS (TLS 1.2+) only when `TLS_CERT_PATH` and `TLS_KEY_PATH` are set (plain HTTP otherwise, for development), and keeps one request budget per source IP shared across all routed endpoints of all services (`429` with `Retry-After` when exceeded).

## Conformance to ICD v1.2
The code implements every interface of ICD v1.2: identification, including forwarding both credentials to CART-INT-01 for guest-cart merging (§4.1); step ordering, invalidation, expiry (with token discard) and cardinality (§4.2); order placement with authorization before the transaction and an all-or-nothing transaction with no network call inside it (§4.3); the CHK-EXT-01..08 and CHK-INT-01 request and response shapes and error codes; CART-INT-01 over HTTP and CART-INT-02 in the transaction (§5.3); AUTH-INT-01 (§5.4); inventory decrement and restore (§5.5); the payment adapter contract, checkout attempt key, timeout and circuit breaker (§5.6); local-only address validation (§5.7); the notifier contract (§5.8); idempotency (§9.6); ownership and uniform 403 on orders (§9.3); payment-data handling (§9.2); and the error envelope (§7).

## Stubs for external services
These are stand-ins until real vendor adapters exist. Each sits behind an interface in `src/integrations/`, so replacing it doesn't touch the routes.

| Dependency | Interface | What runs today |
|---|---|---|
| Payment Gateway, via the Payment Integration Adapter (ICD §5.6) | `PaymentGateway`: `describeToken(token)` → `{valid, brand, last4}`, `authorize({checkoutAttemptKey, amount, currency, paymentToken})` → `{approved, gatewayReference, declineCategory}`, `voidAuthorization({checkoutAttemptKey \| orderId, gatewayReference})` → `boolean`; throws only timeout, unavailable, or token-invalid errors | `createStubPaymentGateway()`, wrapped in `withResilience()` (timeout + circuit breaker on every call, including void). No network calls; no money moves. It records what it was asked (`described`, `authorizations`, `voids`). |
| Email, via the Notification Component (FR-4.16, ICD §5.8) | `Notifier`: `send({to, template, data})`, template `ORDER_CONFIRMATION` or `ORDER_STATUS_CHANGED` | `createStubNotifier()`: records every payload in `sent`, then logs it after the request, retrying a failed delivery |
| Cart Service CART-INT-01 (ICD §5.3) | `CartReader` | **Real**: `httpCartReader(CART_URL, INTERNAL_API_KEY)`, sending `X-Internal-Key` and forwarding the customer's bearer token and/or guest session token |
| Auth Service saved addresses (AUTH-INT-01) | `AddressBook` | **Real**: `httpAddressBook(AUTH_URL, INTERNAL_API_KEY)`, sending `X-Internal-Key` and forwarding the user's own token |

The **stub payment gateway** picks its answer from the payment token's text (from `test_data/25_test_inputs_payment_gateway_mock.csv`, on the `test-data` branch):

| Token contains | Payment step | Confirm |
|---|---|---|
| `invalid` | `422 PAYMENT_TOKEN_INVALID` | -- |
| `unavailable` | `502 PAYMENT_GATEWAY_UNAVAILABLE` | `502` |
| `decline_insufficient_funds` / `decline_expired` / `decline_do_not_honor` / `decline` | OK | `402 PAYMENT_DECLINED`, category `INSUFFICIENT_FUNDS` / `CARD_EXPIRED` / `DO_NOT_HONOR` / `OTHER` |
| `timeout` | OK | `504 PAYMENT_GATEWAY_TIMEOUT` after `PAYMENT_GATEWAY_TIMEOUT_MS`; the attempt is voided |
| `lost_response` | OK | approved at the gateway, but the answer is lost: `504 PAYMENT_GATEWAY_TIMEOUT` at once; the attempt is voided |
| `mastercard` | OK, Mastercard ending 5454 | authorized |
| `wallet` | OK, no brand or last4 (`null`) | authorized |
| anything else (e.g. `tok_visa`) | OK, Visa ending 4242 | authorized |

Three markers combine with any token above (`delay` and `void_fails_once` are test-only, used by the FQT driver, `fqt/`):

- `delay_<n>s` (e.g. `tok_visa_delay_8s`): authorize waits n seconds before answering, like a slow gateway. Past `PAYMENT_GATEWAY_TIMEOUT_MS` it times out as usual.
- `last4_NNNN` (e.g. `tok_decline_insufficient_funds_last4_9995`): the payment step shows the card as ending NNNN instead of 4242 or 5454. The storefront's stub SDK (`services/web/src/payment-sdk.ts`) adds it with the last 4 of the card entered, so the review page shows that card.
- `void_fails_once` (e.g. `tok_visa_void_fails_once`): the first void of that authorization fails with `502` (a cancellation through CHK-INT-01 answers `502 PAYMENT_GATEWAY_UNAVAILABLE` and changes nothing; a void after a failed placement is only logged). The next void is accepted, as if the gateway came back.

## Configuration
| Variable | Default | |
|---|---|---|
| `CHECKOUT_DB_URL` | unset | The service's own connection string; when unset, the `PG*` variables are used. Either way `search_path` is set to `checkout`. |
| `PGHOST`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` | required unless `CHECKOUT_DB_URL` is set | Database connection (`PGPORT` defaults to 5432). The dev container gets them from `.devcontainer/.env`. |
| `JWT_PUBLIC_KEY` | required | PEM public key for the Auth Service's RS256 access tokens, used by the shared verifier (SDD §4.5.2): only RS256 tokens with an unexpired `exp`, `iss: freshcart-auth-service`, `token_type: access`, and `sub`/`email`/`email_verified` claims are accepted; any other bearer token gets `401 UNAUTHORIZED`. |
| `INTERNAL_API_KEY` | required | The shared `X-Internal-Key` sent on internal calls (AUTH-INT-01, CART-INT-01) and required on CHK-INT-01. Must match the other services'. |
| `AUTH_URL` | `http://localhost:3001` | Where AUTH-INT-01 lives |
| `CART_URL` | `http://localhost:3003` | Where CART-INT-01 lives |
| `CHECKOUT_SESSION_TTL_SECONDS` | `1800` | |
| `PAYMENT_METHODS_ENABLED` | `CARD,DIGITAL_WALLET` | |
| `TAX_RATE` | `0.08` | Fraction of the subtotal, rounded half-up to the cent |
| `SHIPPING_FEE` | `5.00` | Flat fee per order |
| `STORE_CURRENCY` | `USD` | |
| `PAYMENT_GATEWAY_TIMEOUT_MS` | `10000` | Bound on every gateway call (describe, authorize, void) |
| `PAYMENT_GATEWAY_CB_FAILURES` | `5` | Gateway failures or timeouts within the window that open the circuit breaker |
| `PAYMENT_GATEWAY_CB_WINDOW_MS` | `60000` | The window those failures are counted in |
| `PAYMENT_GATEWAY_CB_OPEN_MS` | `30000` | How long the breaker stays open (calls fail fast with `502`) before one trial call is let through |

A missing required value or a malformed one stops the service at startup; `npm run keys:generate` writes `JWT_PUBLIC_KEY` and `INTERNAL_API_KEY` to `services/checkout/.env`. The service owns the `checkout` schema (Checkout ICD §5.2): `checkout_sessions`, `order_shipping_addresses`, `orders`, `order_items`, `order_status_history`, `payments`, and `idempotency_keys`, created by its migrations in `migrations/` (`001_create_checkout_tables`, `002_checkout_session_source_address`). The service applies its own pending migrations at startup before it listens (versions in `checkout.schema_migrations`); `npm run db:migrate` applies them on demand. Its connection (`CHECKOUT_DB_URL`, else the `PG*` variables) has `search_path` = `checkout`; inside the order transaction it also reads and updates `cart.carts`, `cart.cart_items`, and `search.products` (and, when an order is cancelled, `search.products` again), always schema-qualified, whose tables the Cart and Product Search services' own migrations create.

## Trying it out
Needs the database, Checkout, the Cart Service (CART-INT-01), and Product Search (which the Cart Service calls); Auth too for registered users.

1. `npm run db:reset` -- recreates `devdb` with every service's tables (including the checkout schema) and the sample catalog.
2. `npm run keys:generate` (once; writes `services/checkout/.env`), then start Product Search, Cart, and `npm run dev:checkout`.
3. Fill a cart through the Cart Service (see `services/cart/README.md`), keeping its `$TOKEN` (guest) or `$ALICE` (registered, an access token from the Auth Service). Then, for a guest:

```bash
G=(-H "X-Cart-Session-Token: $TOKEN" -H 'Content-Type: application/json')
curl -s "${G[@]}" localhost:3004/checkout/address -d '{"address":{"line1":"12 Orchard Lane","city":"Springfield","region":"IL","postalCode":"62704","country":"US"},"contactEmail":"guest@example.com"}' | jq
curl -s "${G[@]}" localhost:3004/checkout/payment-method -d '{"method":"CARD","paymentToken":"tok_visa"}' | jq
SV=$(curl -s "${G[@]}" localhost:3004/checkout/summary | jq -r .summaryVersion)
curl -si "${G[@]}" -H "Idempotency-Key: $(node -e 'console.log(crypto.randomUUID())')" localhost:3004/checkout/confirm -d "{\"summaryVersion\":\"$SV\"}"
```

Use `tok_decline_insufficient_funds` or `tok_timeout` as the payment token to see a declined or timed-out payment roll back (`curl -si` shows the `Server-Timing` header).

These commands call the service directly on port 3004. To go through the API Gateway instead, which routes `/checkout/*` and `/orders/*`, start it with `npm run dev:gateway` and replace `localhost:3004` with `localhost:3000` (or `localhost:8080` when the whole stack runs under `npm run integrate`). CHK-INT-01 below is internal and is never routed by the Gateway, so it is always called on the service's own port.

For a registered user (no `contactEmail`: the token's email is used; a `savedAddressId` from `GET /auth/addresses` works in place of `address`):

```bash
A=(-H "Authorization: Bearer $ALICE" -H 'Content-Type: application/json')
curl -s "${A[@]}" localhost:3004/checkout/address -d '{"address":{"line1":"12 Orchard Lane","city":"Springfield","region":"IL","postalCode":"62704","country":"US"}}' | jq
curl -s "${A[@]}" localhost:3004/checkout/payment-method -d '{"method":"CARD","paymentToken":"tok_visa"}' | jq
SV=$(curl -s "${A[@]}" localhost:3004/checkout/summary | jq -r .summaryVersion)
ORDER=$(curl -s "${A[@]}" -H "Idempotency-Key: $(node -e 'console.log(crypto.randomUUID())')" localhost:3004/checkout/confirm -d "{\"summaryVersion\":\"$SV\"}" | jq -r .orderId)
```

Then the order endpoints (registered users only):

```bash
curl -s "${A[@]}" localhost:3004/orders | jq                  # order history
curl -s "${A[@]}" localhost:3004/orders/$ORDER | jq           # full detail, with statusHistory
curl -s "${A[@]}" localhost:3004/orders/$ORDER/status | jq    # just the current status
```

Move the order through its lifecycle as fulfilment tooling would (CHK-INT-01; `$INTERNAL_API_KEY` from `services/checkout/.env`):

```bash
K=(-H "X-Internal-Key: $INTERNAL_API_KEY" -H 'Content-Type: application/json')
curl -s "${K[@]}" localhost:3004/internal/orders/$ORDER/status -d '{"newStatus":"PROCESSING"}' | jq
curl -s "${K[@]}" localhost:3004/internal/orders/$ORDER/status -d '{"newStatus":"CANCELLED","reason":"Customer request"}' | jq   # voids and restores stock
```

## Tests
`npm test -w @ecommerce/checkout`. The database tests apply the checkout, cart, and search migrations and run the real SQL against [PGlite](https://pglite.dev) (PostgreSQL compiled to WebAssembly, in-process), so they need no Postgres server. PGlite has one connection, so the test database lets one transaction hold it at a time while requests still run concurrently, which is how the concurrent-confirmation tests (TC-CHK-017, TC-CHK-020) race two orders through the cart re-check and authorization before their transactions run one after the other. CART-INT-01 is served by a fake Cart Service (`fakeCartService` in `test/helpers.ts`) that answers from the same database, reached through the real `httpCartReader`. Test names cite the STP v1.1 test case they cover (e.g. `TC-CHK-016`).

| File | Covers |
|---|---|
| `test/checkout.test.ts` | Steps 1–3: identification, address validation (local only), saved addresses, step order, expiry, payment-method handling |
| `test/confirm.test.ts` | Order placement, authorization-before-transaction ordering, a failure injected at each transaction step, every rollback and void path, concurrent confirmations, notifications, idempotency |
| `test/internal.test.ts` | CHK-INT-01: internal key, validation, Table 6-6 transitions, cancellation (void, VOIDED payment, inventory restore), failed voids, status emails |
| `test/orders.test.ts` | Order history, detail, status, ownership (IDOR) |
| `test/units.test.ts` | Money math, config parsing, payment adapter stub, gateway timeout/circuit breaker, notifier stub, AUTH-INT-01 and CART-INT-01 clients |
| `test/schema.test.ts` | The checkout schema built by the migrations |
| `test/app.test.ts` | Health endpoints, error envelope |

## Commands (from the repo root)
- `npm run dev -w @ecommerce/checkout` -- run it in the dev container with reload on save
- `npm test -w @ecommerce/checkout` -- run its tests
- `curl localhost:3004/health` (liveness) / `curl localhost:3004/ready` (can reach the database)
- `docker build --build-arg SERVICE=checkout -t ecommerce/checkout .` -- build its image

Code shared with other services belongs in `packages/shared/`, not here.
