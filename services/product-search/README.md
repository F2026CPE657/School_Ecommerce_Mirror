# Product Search service
Capability thread: **Product Search**. Lists and searches the product catalog.

Package `@ecommerce/product-search`. Same shape as every service:

- `src/app.ts` -- `createApp(db)` builds the Express app. Add routes between the health router and the 404 handler. Dependencies are injected so tests can stub them (see `@ecommerce/shared/testing`).
- `src/server.ts` -- starts the app. Default port **3002** in the dev container; `3000` inside its container.
- `test/` -- Vitest tests.

## Endpoints
Per the [Product Search Service ICD v1.2](../../docs/icd/product-search-service.md) (§4.1, §4.3). Of its endpoints only PCAT-EXT-01 and PCAT-INT-01 are implemented, and PCAT-INT-01 takes a service JWT where the ICD specifies an `X-Internal-Key` header (§4.4).

- `GET /products` (ICD PCAT-EXT-01) -- search, browse, and filter, in `src/products.ts`. Query parameters: `query` (fuzzy, trigram-based match on name and description), `category` (UUID; includes subcategories), `priceMin` / `priceMax` (inclusive, e.g. `4.99`), `brand` (exact, case-insensitive), `page` (default 1), `pageSize` (default 20, max 100). Filters combine with AND. Bad parameters get `400` with `{ "error": { "code": "VALIDATION_ERROR", ... } }`.
  - How fuzzy a match can be is `pg_trgm.word_similarity_threshold`, set on the database by `initdb.sql`.
- `GET /internal/products/{productId}` (ICD PCAT-INT-01) -- service-to-service, in `src/internal.ts`: a product's `id`, `sku`, `name`, `price`, `inventoryCount`, and `availability`, for the Cart Service to check when adding or adjusting a cart item. Requires `Authorization: Bearer <service token>` signed with `SERVICE_JWT_SECRET` with `sub: "cart"`, or it answers `401`. Unknown product (or a non-UUID ID): `404 RESOURCE_NOT_FOUND`. The gateway must never route `/internal/*`.

## Configuration
- `SERVICE_JWT_SECRET` -- HS256 secret for service-to-service tokens; must match the Cart Service's. Unset: every `/internal/*` request gets `401`. The integration deployment sets it for every service (`.devcontainer/docker-compose.yml`).

Try PCAT-INT-01 directly (with `SERVICE_JWT_SECRET=dev-service-secret` in `services/product-search/.env`):

```bash
TOKEN=$(node -e 'console.log(require("jsonwebtoken").sign({sub:"cart"},"dev-service-secret"))')
curl -H "Authorization: Bearer $TOKEN" localhost:3002/internal/products/00000000-0000-4000-b000-000000000008
```

## Testing search and filtering
### 1. Unit tests (no database needed)
From the repo root:

- `npm test -w @ecommerce/product-search` -- every test in this service
- `npm test -w @ecommerce/product-search -- products --reporter=verbose` -- just the search and filtering tests (`test/products.test.ts`), listing each one by name
- `npm test` / `npm run typecheck` -- the whole repo, before you push

These stub the database, so they check validation, pagination, and how filters become SQL parameters, but not the SQL itself (step 2 does that). A pass ends with `Tests  N passed`. The `ECONNREFUSED` stack trace printed along the way is expected: it's the "returns 500 when the database is unreachable" test.

### 2. Against the real database (sample data)
1. `npm run db:reset` -- loads the schema and sample data from `.devcontainer/initdb.sql` into `devdb`. Re-run whenever `initdb.sql` changes; `devdb` only ever holds sample data.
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
| Page past the end | `curl 'localhost:3002/products?page=99'` | `items: []`, `totalItems: 11` |
| Invalid: page size | `curl 'localhost:3002/products?pageSize=500'` | `400`, `VALIDATION_ERROR` on `pageSize` |
| Invalid: price range | `curl 'localhost:3002/products?priceMin=5.00&priceMax=1.00'` | `400`, `VALIDATION_ERROR` on `priceMin` |
| Invalid: price format | `curl 'localhost:3002/products?priceMin=5'` | `400` (prices need two decimals: `5.00`) |
| Invalid: category | `curl 'localhost:3002/products?category=produce'` | `400`, `VALIDATION_ERROR` on `category` |

Add `-i` to any `curl` to see the status code. Sample category IDs (in `initdb.sql`): Produce `...a000-000000000001` (Fruits `...02`, Vegetables `...03`), Dairy `...04` (Milk `...05`, Cheese `...06`), Bakery `...07`, each prefixed `00000000-0000-4000-`.

To look at the data directly: `PGPASSWORD=devpassword psql -h postgres -U devuser -d devdb -c "SELECT sku, name, brand, price, inventory_count FROM products ORDER BY sku;"`

### 3. In the integration deployment
`npm run integrate` builds every service's container and recreates `integrationdb` from `initdb.sql`. Then, from the dev container, run the same requests against `http://product-search:3000`, e.g. `curl 'http://product-search:3000/products?query=milk'`. Not through the gateway yet: it doesn't route `/products` to this service.

## Commands (from the repo root)
- `npm run dev -w @ecommerce/product-search` -- run it in the dev container with reload on save
- `npm test -w @ecommerce/product-search` -- run its tests
- `curl localhost:3002/health` (liveness) / `curl localhost:3002/ready` (can reach the database)
- `docker build --build-arg SERVICE=product-search -t ecommerce/product-search .` -- build its image

Code shared with other services belongs in `packages/shared/`, not here.
