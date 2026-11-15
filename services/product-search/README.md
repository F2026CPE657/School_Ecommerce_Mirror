# Product Search service
Capability thread: **Product Search**. Lists and searches the product catalog.

Package `@ecommerce/product-search`. Same shape as every service:

- `src/app.ts` -- `createApp(db, { internalApiKey })` builds the Express app. Add routes between the health router and the 404 handler. Dependencies are injected so tests can stub them (see `@ecommerce/shared/testing`).
- `src/server.ts` -- starts the app. Default port **3002** in the dev container; `3000` inside its container.
- `test/` -- Vitest tests.

## Endpoints
Per the [Product Search Service ICD v1.2](../../docs/icd/product-search-service.md) (§4.1, §4.3); every endpoint it defines is implemented. Public endpoints need no token and ignore any `Authorization` header (§4.4).

- `GET /products` (ICD PCAT-EXT-01) -- search, browse, filter, and sort, in `src/products.ts`. Query parameters: `query` (fuzzy, trigram-based match on name and description), `category` (UUID; includes subcategories), `priceMin` / `priceMax` (inclusive; a non-negative decimal with up to two fractional digits, e.g. `4`, `4.5`, `4.99`), `brand` (exact, case-insensitive), `sort` (`relevance`, `price_asc`, `price_desc`, `name_asc`, `name_desc`; default `relevance` with `query`, else `name_asc`; `relevance` without `query`, or any other value, is `400`), `page` (default 1), `pageSize` (default 20, max 100). Filters combine with AND. Bad parameters (including a non-integer `page`/`pageSize`, `pageSize` below 1, or a parameter given twice) get `400` with `{ "error": { "code": "VALIDATION_ERROR", "message": ..., "details": { "parameter": "<name>" } } }`; an empty value (`query=`) counts as absent. A well-formed `category` that matches no category returns an empty page. `totalPages` is 0 when nothing matches, and a page beyond `totalPages` returns `200` with an empty `items` array. Each item's `primaryImageUrl` is its image with the lowest `sort_order` (ties by image id), or `null` when it has no images. Ties within every sort order, relevance included, are broken by product id, so pages never repeat or skip a product.
  - How fuzzy a match can be is `pg_trgm.word_similarity_threshold`, set on the database by `.devcontainer/initdb.sql` (which otherwise only creates the `pg_trgm` extension).
- `GET /products/featured` (ICD PCAT-EXT-05) -- up to `limit` featured products (`is_featured`), as the same summaries, `{ "items": [...] }`, not paginated. `limit` default 10, 1 to 50, else `400`. Ordered by name, then id (ICD PCAT-EXT-05). Search/filter parameters are ignored. Registered before `/products/:productId`, so `featured` is never read as a product id.
- `GET /products/{productId}` (ICD PCAT-EXT-02) -- Table 5-2 detail: `id`, `sku`, `name`, `description`, `price`, `brand`, `category` `{ id, name }`, `images` (zero or more `{ id, url, sortOrder }`, by `sortOrder` then id), `inventoryCount`, `availability`. Unknown or non-UUID id: `404 RESOURCE_NOT_FOUND`.
- `GET /categories` (ICD PCAT-EXT-03) -- in `src/categories.ts`: `{ "categories": [{ id, name, parentCategoryId, hasSubcategories }] }`, the root categories, or with `parentId` the direct children of that category. Non-UUID `parentId`: `400 VALIDATION_ERROR`; unknown `parentId`: `404 RESOURCE_NOT_FOUND`. Ordered by name, then id (ICD PCAT-EXT-03).
- `GET /categories/{categoryId}` (ICD PCAT-EXT-04) -- `{ id, name, parentCategoryId, subcategories: [{ id, name }] }` (subcategories by name, then id). Unknown or non-UUID id: `404 RESOURCE_NOT_FOUND`.
- `GET /internal/products/{productId}` (ICD PCAT-INT-01) -- service-to-service, in `src/internal.ts`: a product's `id`, `sku`, `name`, `price`, `inventoryCount`, and `availability`, for the Cart Service (or any other internal caller) to check when adding or adjusting a cart item. Key-only (§4.4): requires `X-Internal-Key: <INTERNAL_API_KEY>` and no customer credential; a missing or wrong key gets `401 UNAUTHORIZED`. Unknown product (or a non-UUID ID): `404 RESOURCE_NOT_FOUND`. The gateway never routes `/internal/*` (it answers `404 RESOURCE_NOT_FOUND`).

## Configuration
- `SEARCH_DB_URL` (optional) -- the service's own connection string; when unset, the `PG*` variables below are used. Either way every connection's `search_path` is `search, public`.
- `PGHOST`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` (required unless `SEARCH_DB_URL` is set; `PGPORT` defaults to 5432) -- database connection. The dev container gets them from `.devcontainer/.env`.
- The `search` schema (`categories`, `products`, `product_images` and the PS ICD §4.2.1 indexes, plus the sample catalog) is created by the migrations in `migrations/`, which the service applies itself at startup before it listens (versions in `search.schema_migrations`); `npm run db:migrate` applies them on demand. Checkout's order transaction also writes `search.products.inventory_count`.
- `INTERNAL_API_KEY` (required) -- the shared `X-Internal-Key` that PCAT-INT-01 callers must send; must match the Cart Service's. `npm run keys:generate` writes it to `services/product-search/.env`; the integration deployment sets it (`.devcontainer/docker-compose.yml`).

The service refuses to start without a required variable. Public endpoints don't verify access tokens and ignore any `Authorization` header (SDD §2.5).

Try PCAT-INT-01 directly:

```bash
KEY=$(grep '^INTERNAL_API_KEY=' services/product-search/.env | cut -d= -f2-)
curl -H "X-Internal-Key: $KEY" localhost:3002/internal/products/00000000-0000-4000-b000-000000000008
```

## Testing search and filtering
### 1. Unit tests (no database needed)
From the repo root:

- `npm test -w @ecommerce/product-search` -- every test in this service
- `npm test -w @ecommerce/product-search -- products --reporter=verbose` -- just the search and filtering tests (`test/products.test.ts`), listing each one by name
- `npm test` / `npm run typecheck` -- the whole repo, before you push

`test/products.test.ts` and `test/catalog.test.ts` stub the database, so they check validation, pagination, and how filters and sorts become SQL; `test/search.db.test.ts` and `test/schema.test.ts` run the real migrations and SQL in an in-memory PostgreSQL (PGlite) against the sample catalog, including `EXPLAIN` checks that the queries can use the ICD §4.2.1 indexes. A pass ends with `Tests  N passed`.

### 2. Against the real database (sample data)
1. `npm run db:reset` -- recreates `devdb` and applies every service's migrations, including this service's `search` schema and sample catalog (`migrations/002_sample_catalog`). Re-run it to start over; `devdb` only ever holds sample data. (The service also applies its own pending migrations whenever it starts.)
2. `npm run dev:search` -- starts the service on port 3002, reloading on save.
3. In another terminal, try the requests below (add `| jq` to pretty-print). Expected results are for the sample data.

| What | Command | Expect |
|---|---|---|
| Browse everything | `curl 'localhost:3002/products'` | all 11 products, A-Z by name, `totalItems: 11` |
| Search | `curl 'localhost:3002/products?query=banana'` | Banana Nut Muffins, Organic Bananas |
| Search with a typo | `curl 'localhost:3002/products?query=mozarela'` | Fresh Mozzarella |
| Search matches descriptions too | `curl 'localhost:3002/products?query=gallon'` | Oat Milk, Whole Milk |
| No matches | `curl 'localhost:3002/products?query=xyzzy'` | `items: []`, `totalItems: 0` |
| Category (includes subcategories) | `curl 'localhost:3002/products?category=00000000-0000-4000-a000-000000000001'` | 5 products: Produce's Fruits and Vegetables |
| Price range | `curl 'localhost:3002/products?priceMin=3.00&priceMax=5.00'` | 4 products: Oat Milk, Sharp Cheddar Cheese, Strawberries, Whole Milk |
| Brand (any case) | `curl 'localhost:3002/products?brand=citybakery'` | Banana Nut Muffins, Sourdough Bread |
| Filters combined | `curl 'localhost:3002/products?category=00000000-0000-4000-a000-000000000004&priceMax=4.50'` | Oat Milk, Whole Milk (Dairy, at most 4.50) |
| Search + filter | `curl 'localhost:3002/products?query=milk&brand=oatly'` | Oat Milk |
| Pagination | `curl 'localhost:3002/products?pageSize=2&page=2'` | 2 items, `page: 2`, `totalPages: 6` |
| Page past the end | `curl 'localhost:3002/products?page=99'` | `200`, `items: []`, `totalItems: 11` |
| Invalid: page size | `curl 'localhost:3002/products?pageSize=500'` | `400`, `VALIDATION_ERROR` on `pageSize` |
| Invalid: price range | `curl 'localhost:3002/products?priceMin=5.00&priceMax=1.00'` | `400`, `VALIDATION_ERROR` on `priceMin` |
| Price bound without decimals | `curl 'localhost:3002/products?priceMin=3&priceMax=5'` | same 4 products as `3.00`-`5.00` |
| Invalid: price format | `curl 'localhost:3002/products?priceMin=4.999'` | `400` (at most two fractional digits) |
| Invalid: category | `curl 'localhost:3002/products?category=produce'` | `400`, `VALIDATION_ERROR` on `category` |
| Sort by price | `curl 'localhost:3002/products?sort=price_desc&pageSize=3'` | Banana Nut Muffins, Sourdough Bread, Fresh Mozzarella |
| Sort by name, descending | `curl 'localhost:3002/products?sort=name_desc&pageSize=2'` | Whole Milk, Strawberries |
| Invalid: relevance without query | `curl 'localhost:3002/products?sort=relevance'` | `400`, `VALIDATION_ERROR` on `sort` |
| Featured | `curl 'localhost:3002/products/featured'` | Organic Bananas, Sourdough Bread, Strawberries, Whole Milk |
| Featured, limited | `curl 'localhost:3002/products/featured?limit=2'` | Organic Bananas, Sourdough Bread |
| Invalid: featured limit | `curl 'localhost:3002/products/featured?limit=51'` | `400`, `VALIDATION_ERROR` on `limit` |
| Product detail | `curl 'localhost:3002/products/00000000-0000-4000-b000-000000000001'` | Organic Bananas, category Fruits, 2 images, `inventoryCount: 150` |
| Unknown product | `curl 'localhost:3002/products/bananas'` | `404`, `RESOURCE_NOT_FOUND` |
| Root categories | `curl 'localhost:3002/categories'` | Bakery, Dairy, Produce |
| Child categories | `curl 'localhost:3002/categories?parentId=00000000-0000-4000-a000-000000000001'` | Fruits, Vegetables |
| Category detail | `curl 'localhost:3002/categories/00000000-0000-4000-a000-000000000004'` | Dairy, subcategories Cheese, Milk |

Add `-i` to any `curl` to see the status code. Sample category IDs (in `migrations/002_sample_catalog.up.sql`): Produce `...a000-000000000001` (Fruits `...02`, Vegetables `...03`), Dairy `...04` (Milk `...05`, Cheese `...06`), Bakery `...07`, each prefixed `00000000-0000-4000-`.

To look at the data directly: `psql -c "SELECT sku, name, brand, price, inventory_count FROM search.products ORDER BY sku;"`

### 3. In the integration deployment
`npm run integrate` builds every service's container and recreates `integrationdb` from `initdb.sql` and the services' migrations. The gateway routes `/api/products` and `/api/categories` to this service's `/products` and `/categories`, so run the same requests through it with `/api` in front: from the host at `http://localhost:8080/api`, e.g. `curl 'http://localhost:8080/api/products?query=milk'`, or from the dev container at `http://gateway:3000/api` (e.g. `curl 'http://gateway:3000/api/categories'`). The gateway serves plain HTTP here (HTTPS only when `TLS_CERT_PATH`/`TLS_KEY_PATH` are set). It rate-limits each source IP to one budget shared across all routed public endpoints (`RATE_LIMIT_MAX`, default 100, per `RATE_LIMIT_WINDOW_MS`, default 60000): beyond it, `429 RATE_LIMITED` with `Retry-After`. If this service is down or doesn't answer within 30 s, the gateway returns `502 DEPENDENCY_UNAVAILABLE`. `/internal/products/...` is not routed (`404`); reach it directly from the dev container at `http://product-search:3000` with the `X-Internal-Key` header.

## Commands (from the repo root)
- `npm run dev -w @ecommerce/product-search` -- run it in the dev container with reload on save
- `npm test -w @ecommerce/product-search` -- run its tests
- `curl localhost:3002/health` (liveness) / `curl localhost:3002/ready` (can reach the database)
- `docker build --build-arg SERVICE=product-search -t ecommerce/product-search .` -- build its image

Code shared with other services belongs in `packages/shared/`, not here.
