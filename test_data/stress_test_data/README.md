# FreshCart Performance Test Dataset

Supports the performance/scalability test cases in the FreshCart Software Test
Plan (STP §13.7), in particular:

| STP Test Case | What this data is for |
|---|---|
| TC-PERF-004 | 100,000+ SKU catalog for search/filter scalability |
| TC-PERF-001 | Realistic volume/variety of products to exercise the ≥95%-under-500ms search target |
| TC-PERF-003 | A bulk pool of user accounts to drive 500-concurrent-user load generation |

This is a **generated, synthetic** dataset — deliberately large rather than
hand-curated. For small, purpose-built edge-case fixtures (boundary prices,
out-of-stock items, SQL-injection probes, etc.), use the earlier
`FreshCart_Sample_Test_Data.zip` package instead; the two are meant to be used
separately, in separate test environments.

## Contents

| File | Rows (default) | Notes |
|---|---|---|
| `generate_performance_dataset.py` | — | The generator script. Re-run it to regenerate at a different scale. |
| `performance_categories.csv` | 64 | 12 departments + 52 leaf subcategories |
| `performance_products.csv` | 100,000 | SRS §3.4 `Products` shape: id, sku, name, description, price, brand, category_id, inventory_count |
| `performance_users.csv` | 2,000 | SRS §3.4 `Users` shape, for concurrency/load-test virtual users |

Product names are generated department-consistently (e.g. only Bakery leaf
categories get bread/bagel/croissant-type names), so category and price-range
filters behave realistically at scale. ID ranges (`category_id` ≥ 1001,
product `id` ≥ 100001, user `id` ≥ 500001) are offset from the small curated
dataset so the two can coexist in one environment without collision, if ever
needed — though running them separately is recommended.

## Regenerating at a different scale

```bash
# Default: 100,000 products, 2,000 users, seed 42
python3 generate_performance_dataset.py

# Larger catalog, more concurrent-load users
python3 generate_performance_dataset.py --products 250000 --users 5000

# Small run for a quick CI smoke test of the load-test scripts themselves
python3 generate_performance_dataset.py --products 5000 --users 200 --outdir ./ci_run

# Different seed = a different (but still reproducible) random dataset
python3 generate_performance_dataset.py --seed 7
```

The same seed always produces byte-identical output, so results are
reproducible across test runs, machines, and CI pipelines.

## Passwords

As with the functional dataset, `performance_users.csv.password_hash` is a
placeholder string, not a real hash. For load testing, seed these accounts
through the application's real registration/hashing path, or generate hashes
in bulk from the deterministic plaintext pattern `LoadTest!<user id>`
(e.g. user `500001` → `LoadTest!500001`), which satisfies the FR-1.4
complexity rule. **Synthetic, test-only — never reuse this pattern outside a
disposable load-test environment.**

## Using this with a load-testing tool

This package provides the *data*, not a load-test harness. Point whatever
tool you're using (k6, Artillery, Locust, JMeter, etc.) at the running API and:

- For TC-PERF-001 / TC-PERF-004: issue search and category/price/brand-filter
  requests using terms and ranges sampled from `performance_products.csv`
  (e.g. pull random `name` substrings and `price` values as query parameters)
  and assert the ≥95%-under-500ms target from SRS §3.3.
- For TC-PERF-003: authenticate as a rotating sample of the 2,000 accounts in
  `performance_users.csv` to simulate 500 concurrent active users, and confirm
  response times don't degrade versus a low-concurrency baseline.
- For TC-PERF-002 / TC-PERF-005 (cart update and checkout timing): reuse the
  cart/checkout flows and account credentials from the earlier curated
  functional dataset — those don't need catalog scale to test.

## Environment note

Loading 100,000+ rows is enough to matter for `COPY`/bulk-insert performance
too. Prefer PostgreSQL's `COPY performance_products FROM 'performance_products.csv' CSV HEADER;`
over row-by-row `INSERT`s when seeding the staging database.
