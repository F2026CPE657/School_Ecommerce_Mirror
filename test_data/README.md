# FreshCart Sample Test Data

Curated, synthetic test fixtures for functional and edge-case testing of FreshCart,
aligned to the FreshCart SRS (v1.0) data model and traceable to the Test Case IDs
in the FreshCart Software Test Plan (STP, v1.0). This is **not** a performance/load
dataset (no 100,000-SKU catalog) — it's a small, deliberately curated set designed
to exercise positive paths, negative paths, and documented boundary conditions.

Every non-schema column is named `test_notes` (or similar) and is a fixture
annotation only — it is not part of the FreshCart logical data model in SRS §3.4
and should be dropped (or kept as a DB comment) before loading into a real schema.

## Files

### Database seed data (SRS §3.4 entities)
Load in this order to satisfy foreign-key dependencies:

| # | File | Table | Notes |
|---|------|-------|-------|
| 1 | `01_categories.csv` | Categories | Self-referencing hierarchy (`parent_category_id`) |
| 2 | `02_products.csv` | Products | Includes an extra `featured_not_in_srs_schema` column (FR-2.9 has no dedicated column in the SRS's logical model — add one, or derive "featured" from a join table, before loading) |
| 3 | `03_product_images.csv` | Product_Images | |
| 4 | `04_users.csv` | Users | `password_hash` is a **placeholder string**, not a real hash — see "Passwords" below |
| 5 | `06_addresses.csv` | Addresses | |
| 6 | `07_carts.csv` | Carts | `user_id` blank = guest cart |
| 7 | `08_cart_items.csv` | Cart_Items | |
| 8 | `09_orders.csv` | Orders | `user_id` blank = guest-checkout order |
| 9 | `10_order_items.csv` | Order_Items | Price snapshots are intentionally frozen even where the current product price has since changed |
| 10 | `11_payments.csv` | Payments | |

`05_seed_user_credentials.csv` is a companion file, not a table — see "Passwords" below.

### API-level test inputs (payloads, not persisted state)
These are **not** meant to be loaded into the database. Each row is a request
payload or simulated scenario to submit against the running API, with an
expected outcome and the STP Test Case ID it supports.

| File | Covers |
|------|--------|
| `20_test_inputs_registration.csv` | FR-1.1–1.4 registration validation, including all five password-complexity rules and a SQL-injection-style display name |
| `21_test_inputs_login.csv` | FR-1.7–1.11 authentication, generic-error-message check, and the 3-failed-attempt lockout/throttle sequence |
| `22_test_inputs_password_reset.csv` | FR-1.13 reset-token issuance, single-use, and expiry |
| `23_test_inputs_checkout_address.csv` | FR-4.2–4.4 shipping-address validation, plus the address-validation third-party integration (accept, normalize, and outage-fallback cases) |
| `24_test_inputs_search_queries.csv` | FR-2.1–2.9 search, fuzzy match, filtering, pagination, and injection/XSS probes |
| `25_test_inputs_payment_gateway_mock.csv` | Simulated payment-gateway responses (success, decline, timeout) for FR-4.6 and reliability testing |

## Passwords

`04_users.csv.password_hash` contains the literal string
`PLACEHOLDER_HASH_REGENERATE_BEFORE_USE` for every row — these are **not**
usable bcrypt/argon2 hashes. Two ways to seed real accounts:

1. **Preferred:** seed via the application's own registration endpoint using the
   plaintext passwords in `05_seed_user_credentials.csv`, so hashing/salting goes
   through the real code path.
2. Or run each plaintext password through the application's actual hashing
   function and substitute the result before a direct database load.

`05_seed_user_credentials.csv` passwords follow the pattern `TestPass!01`…`TestPass!12`
and satisfy the FR-1.4 complexity rule. **Synthetic test-only credentials —
never reuse this pattern outside a disposable test environment.**

## Internal consistency notes

- Order totals in `09_orders.csv` reconcile with the line items in `10_order_items.csv`
  (subtotal = Σ line items; total = subtotal + tax + shipping_fee).
- Cart 4 (`07_carts.csv`) is marked `converted` and its former contents match
  Order 3's line items — useful for verifying cart-to-order conversion (FR-3.9)
  and cart-clearing (FR-3.10) without needing to script the conversion yourself.
- Product SKU-1007 (0 in stock) and SKU-1008 (1 in stock) are the intended
  fixtures for the FR-3.3 inventory-boundary test (TC-CART-003) — attempt to
  add/increase quantity against these directly via the API rather than seeding
  an already-invalid cart row.

## Not included here

- A 100,000-SKU catalog or concurrent-user data for the performance tests in
  STP §13.7 (TC-PERF-001–005) — that requires a separate generation script sized
  to your staging environment; happy to build one if useful.
- Real third-party sandbox credentials for the payment gateway, address
  validation, or email provider — those must come from each vendor.
