# Checkout service
Capability thread: **Checkout**. Turns a cart into an order through a multi-step checkout, then serves order history and tracking.

Package `@ecommerce/checkout`. Same shape as every service:

- `src/app.ts` -- `createApp(db, options)` builds the Express app. The database and every external dependency (payment gateway, address validation, Auth Service, email) are injected so tests can stub them.
- `src/server.ts` -- starts the app. Default port **3004** in the dev container; `3000` inside its container.
- `test/` -- Vitest tests.

Governing spec: **FreshCart Checkout/Order Service ICD v1.2** (Draft, 2026-10-11; traces to SRS v1.2, SDD v1.2, STP v1.1). The code was first built from the OpenAPI file, which was derived from ICD v1.0, so it doesn't yet match v1.2 everywhere; see [Conformance to ICD v1.2](#conformance-to-icd-v12).

Traceability: every route handler starts with a header naming its ICD interface, its "Traces to" FRs (SRS v1.2 numbering, from the ICD's Traces To rows), and a plain-English description taken from the ICD. Rules inside are commented with the ICD section and FR they satisfy (e.g. `// FR-4.13, §5.5: ...`). Each place where the code still differs from v1.2 is marked `ICD v1.2 gap:`, so `grep -rn "ICD v1.2 gap" src` lists them all. Test names cite FRs and STP test cases, using only the test-case IDs the ICD ties to a specific behaviour. The STP in `docs/` is v1.0, whose numbering differs from v1.1.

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
| `POST /internal/orders/{orderId}/status` | CHK-INT-01 | FR-4.14, FR-4.16, FR-4.17 | **not implemented** |

**Who's calling (ICD §4.1).** `/checkout/*` accepts a registered user (`Authorization: Bearer <access token>`) or a guest (`X-Cart-Session-Token`, the token the Cart Service issued). If both are sent, the bearer token wins. Checkout never creates a cart, so an unknown or expired guest token gets `401`. `/orders/*` requires a bearer token.

**Step order (ICD §4.2).** address → payment-method → summary → confirm. A step called too early gets `409 CHECKOUT_STEP_OUT_OF_ORDER` with `details.requiredStep`. Re-submitting an earlier step clears the later ones. A session expires `CHECKOUT_SESSION_TTL_SECONDS` after its last completed step (`410`); start again at the address step.

**Placing the order (ICD §4.3).** `POST /checkout/confirm` runs in one database transaction:
1. Lock and read the cart.
2. Check the summary is still what the customer reviewed (`409 SUMMARY_STALE` otherwise).
3. Decrement inventory (§5.5; `409 INSUFFICIENT_INVENTORY` if any item is short).
4. Write the order, its items, and its address snapshot.
5. Authorize payment.
6. Record the payment.
7. Clear the cart (CART-INT-02).
8. Commit.

Any failure rolls all of it back. The confirmation email goes out only after commit, and an email failure never fails the order.

ICD v1.2 §4.3 orders this differently: it reads and re-validates the cart through CART-INT-01, *authorizes payment before the transaction opens*, and voids the authorization if the transaction then fails, so no network call is made while row locks are held. The code still follows the v1.0 order above.

**Idempotency (ICD §9.6).** `Idempotency-Key` (a UUID v4) is required. A retry with the same key, body, and caller within 24 hours returns the original `201` with `Idempotent-Replayed: true`, without placing a second order. The same key with a different body or caller gets `409 IDEMPOTENCY_KEY_REUSED`.

**Errors.** Every error is `{ "error": { "code", "message", "details" } }` (ICD §7, Table 7-1). A database outage is `503 SERVICE_UNAVAILABLE`; anything unexpected is `500 INTERNAL_ERROR` with no internals. `429 RATE_LIMITED` and TLS are API Gateway controls, not this service's.

## Conformance to ICD v1.2
The code matches ICD v1.2 on: identification (§4.1, apart from guest-cart merging); step ordering, invalidation, expiry and cardinality (§4.2); all-or-nothing order placement with cart and inventory written directly in the transaction (§4.3, §5.3 CART-INT-02, §5.5); the CHK-EXT-01..08 request and response shapes (except as noted below); idempotency (§9.6); ownership and uniform 403 on orders (§9.3); payment-data handling (§9.2); and the error envelope (§7).

Where it still differs (each is also marked `ICD v1.2 gap:` in the code):

| # | ICD v1.2 | Code today | Needs |
|---|---|---|---|
| 1 | §4.3: authorize payment *before* the transaction; void if the transaction fails | Authorizes inside the transaction | Checkout only |
| 2 | §5.7 withdrawn: local format checks only; no `addressValidation`, no `422 ADDRESS_UNDELIVERABLE` | Still calls the v1.0 stub validator and returns both | Checkout only |
| 3 | Table 6-1: `paymentMethod` has method, brand, last4; never an expiry date | CHK-EXT-03 also returns `expiryMonth`/`expiryYear` | Checkout only |
| 4 | CHK-EXT-01: a guest sending `savedAddressId` gets `400` | `401` | Checkout only |
| 5 | §4.2: payment token discarded on session expiry | Kept until the next address step | Checkout only |
| 6 | Table 6-5: payment status AUTHORIZED or VOIDED only | Schema also allows CAPTURED | Checkout only |
| 7 | §5.6.2: gateway keyed by a checkout attempt key (session ID + Idempotency-Key); breaker counts 5 failures in 60 s | Keyed by order ID; breaker counts 5 consecutive failures | Checkout only |
| 8 | §5.8: `Notification.send({ to, template, data })` with ORDER_CONFIRMATION and ORDER_STATUS_CHANGED | `orderConfirmed()` only | Checkout only |
| 9 | §5.2: `checkout` schema via `CHECKOUT_DB_URL`; `order_shipping_addresses` table; columns `product_name`, `card_brand`, `card_last4`, `updated_at`; status history with `from_status`/`to_status`/`reason` | Public schema via `PG*`; address as `ship_*` columns on `orders`; v1.0 column names | Checkout + DB scripts |
| 10 | §5.9 CHK-INT-01: internal status updates, cancellation with void and inventory restore, `404 ORDER_NOT_FOUND`, `409 INVALID_STATUS_TRANSITION` | Not implemented | Checkout only |
| 11 | §5.3 CART-INT-01: `GET /internal/carts/current` on the Cart Service, with `X-Internal-Key` and the forwarded credential; Cart re-checks availability (FR-3.9) and merges a guest cart into a user's cart | Reads the cart tables directly | Cart Service route |
| 12 | §5.4 AUTH-INT-01: `GET /internal/auth/addresses/{id}` with `X-Internal-Key`; uniform `403`; unreachable is `502 DEPENDENCY_UNAVAILABLE` | `GET /internal/addresses/{id}` with a service token; passes `404` through; unreachable is `503` | Auth Service path + Checkout |
| 13 | §9.5: `X-Internal-Key` on every internal call | A short-lived service token (`X-Service-Token`, signed with `SERVICE_JWT_SECRET`) on every internal call, checked against the shared caller registry; see the root README's Integration Layer | Decision |
| 14 | §5.4: RS256 with `JWT_PUBLIC_KEY` only | Also accepts HS256 `JWT_SECRET` when no public key is set (dev) | Decision |

Open question in the ICD itself: §5.6.3 maps an invalid token at confirmation to `422 PAYMENT_TOKEN_INVALID`, but CHK-EXT-05's error table has no 422. The code answers `402 PAYMENT_DECLINED` (category `OTHER`).

## Stubs for external services
These are stand-ins until real vendor adapters exist. Each sits behind an interface in `src/integrations/`, so replacing it doesn't touch the routes.

| Dependency | Interface | What runs today |
|---|---|---|
| Payment Gateway, via the Payment Integration Adapter (ICD §5.6) | `PaymentGateway` | `createStubPaymentGateway()`, wrapped in `withResilience()` (timeout + circuit breaker). No network calls; no money moves. |
| Address validation (ICD v1.0 §5.7; withdrawn in v1.2) | `AddressValidator` | `createStubAddressValidator()` |
| Email, via the Notification Component (FR-4.16, ICD §5.8) | `Notifier` | `consoleNotifier`: logs the email |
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
| `SERVICE_JWT_SECRET` | unset | Signs the service token Checkout sends with AUTH-INT-01; must match the Auth Service's. Unset: saved-address lookups get `503`. |
| `CHECKOUT_SESSION_TTL_SECONDS` | `1800` | |
| `PAYMENT_METHODS_ENABLED` | `CARD,DIGITAL_WALLET` | |
| `TAX_RATE` | `0.08` | Fraction of the subtotal, rounded half-up to the cent |
| `SHIPPING_FEE` | `5.00` | Flat fee per order |
| `STORE_CURRENCY` | `USD` | |
| `PAYMENT_GATEWAY_TIMEOUT_MS` | `10000` | |
| `ADDRESS_VALIDATION_TIMEOUT_MS` | `3000` | ICD v1.0 only; address validation is withdrawn in v1.2 (§5.7) |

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
