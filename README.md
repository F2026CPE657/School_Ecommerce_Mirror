# E-commerce Website
[STUB 'ABOUT' SECTION]

# Get Started

## Initialization
The initial automatic setup has three main parts. 

The first is the automatic setup of the VS Code extensions, which should be seen on the left upon opening the dev container. If you add any extensions, they will not be shared unless added to the dev container file. This can be done by right-clicking an extension and clicking `add to devcontainer.json`.

The second is the dev container workspace. It installs psql (in order to communicate with the database) and runs an `npm install` to install the dependencies in package.json. This will update the package-lock.json and may cause diffs. This is useful so we be know when dependencies have changed in case that causes breaks. There is also a devcontainer-lock.json for the same reason.

The third is the Database. The initialization script keeps running, but now it waits for the database container to spin up before continuing. Once the container is up, `initdb.sql` is run against the database (extensions and database settings only), then `npm run db:migrate` creates every service's tables (see [Database schemas and migrations](#database-schemas-and-migrations)).

Current Automation Flow:
1. Start spin up on dev container
2. Start spin up on postgres container
3. Wait for default installs to finish 
4. Install psql on dev container
5. Install project dependencies (npm)
6. Wait for postgres container to finish spinning up
7. Initialize database

## Setup Instructions
https://docs.google.com/document/d/1cw_2nKiuHOT51zaknnZM-ZYrbfFHaE__x9PJRyJQZS8/edit?usp=sharing

## Secrets and Local Configuration
No secret, key, or database password is committed (SDD §2.3): they all come from environment variables, which for local development live in git-ignored `.env` files.

1. **Before opening the dev container the first time**, copy `.devcontainer/.env.example` to `.devcontainer/.env` and set `POSTGRES_PASSWORD` to a password of your own. Docker Compose reads it for the `postgres` container and passes `PGHOST`/`PGUSER`/`PGPASSWORD`/`PGDATABASE` into the dev container, and refuses to start without it. If your postgres volume was created before this change, it was initialized with the old built-in password `devpassword`: either put that in `.devcontainer/.env`, or wipe the volume (see `.devcontainer/scripts/db-reset.sh`). After adding the variables, run "Dev Containers: Rebuild Container" once so the dev container picks them up.
2. **Inside the dev container**, run `npm run keys:generate`. It creates your own RS256 signing key pair (`JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY`) and internal API key (`INTERNAL_API_KEY`, the `X-Internal-Key` every `/internal/*` call sends) and writes them to `.devcontainer/.env` (for `npm run integrate`) and to each service's `services/<name>/.env` (for `npm run dev:*`): Auth gets all three, Cart and Checkout the public key and internal key, Product Search the internal key. Safe to re-run; existing values are kept.

Every service refuses to start without the settings it needs (`PG*`; plus `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY`, `INTERNAL_API_KEY` as above). Only the Auth Service may fall back to a throwaway key pair, and only with `ALLOW_EPHEMERAL_KEYS=true`.

## Test the Database by using these Commands
`psql -c "\dt"` (the dev container's `PG*` variables point it at `devdb`)

`psql`

## Test the App by using these Commands
`curl http://localhost:3000/health`

`curl http://localhost:3000/ready`


## Database npm scripts
These run from inside the dev container and require a one-time "Dev Containers: Rebuild Container" after pulling this change (they need the `docker-outside-of-docker` feature, which gives this container access to the host's Docker daemon so it can control the sibling `postgres` container).

- `npm run db:up` -- starts the postgres container (no-op if it's already up) and waits until it's accepting connections.
- `npm run db:down` -- stops the postgres container. The data volume is left intact.
- `npm run db:reset` -- resets `devdb` back to a clean, freshly-initialized state: brings postgres up if it's down, drops and recreates the `devdb` database, re-runs `initdb.sql` against it, and applies every service's migrations (`integrationdb` is not affected). This resets the database itself rather than wiping the underlying volume (equivalent end result, much faster). A true volume wipe is still possible manually if ever needed -- see the comment at the top of `.devcontainer/scripts/db-reset.sh`.
- `npm run db:migrate` -- applies every service's pending schema migrations to the database the `PG*` variables name (`devdb` in the dev container). `npm run db:migrate -- up cart` does one service; `npm run db:migrate -- down checkout [--steps N]` rolls back that service's latest migration(s).

## Database schemas and migrations
One PostgreSQL database, one schema per service (SDD §2.3, §3.3): `auth` (Auth), `search` (Product Search), `cart` (Cart), `checkout` (Checkout). `.devcontainer/initdb.sql` does database-level setup only (the `pg_trgm` extension and its similarity threshold); every table is created by the owning service's versioned migrations in `services/<service>/migrations/NNN_name.up.sql` / `NNN_name.down.sql`. The Product Search migrations include the sample catalog (`002_sample_catalog`).

**Each service applies its own pending migrations when it starts**, before it listens (`migrateOnStartup` in `packages/shared/src/migrations.ts`, retrying while the database is still starting; a failing migration stops the service). The runner creates the schema if needed, runs each migration in its own transaction with `search_path` set to the schema, records applied versions in `<schema>.schema_migrations`, takes an advisory lock so replicas can start together, and can roll back (`down`). `npm run db:migrate` runs the same runner on demand; `db:reset` and `integrate` use it right after recreating a database.

Each service connects with its own connection string -- `AUTH_DB_URL`, `SEARCH_DB_URL`, `CART_DB_URL`, `CHECKOUT_DB_URL` -- falling back to the `PG*` variables when it is unset (as in the dev container), and sets `search_path` to its schema. There are no foreign keys across schemas; the only cross-schema statements are Checkout's order transaction writes to `cart.carts`, `cart.cart_items`, and `search.products`, which are schema-qualified. All services use the same database role.

To change a schema, add the next-numbered `.up.sql`/`.down.sql` pair to the owning service's `migrations/` folder; never edit a migration that has already been applied somewhere.

# Repository Layout
This is an npm workspaces monorepo. Run `npm install` once at the root; it links every workspace into `node_modules/@ecommerce/`.

- `services/gateway/` -- the API gateway (`@ecommerce/gateway`), the public entry point: routing, TLS, rate limiting, CORS, and aggregated health (see [The API Gateway](#the-api-gateway)).
- `services/auth/`, `services/product-search/`, `services/cart/`, `services/checkout/` -- one service per capability thread, each implementing its ICD; each folder's README has its commands.
- `services/web/` -- the storefront web pages (`@ecommerce/web`, React + Vite): product search, sign in / create account, cart, checkout, and order history, all calling the real services through the gateway; see its README.
- `packages/shared/` -- code every service uses (`@ecommerce/shared`): the postgres pool, the `Db` interface, the schema-migration runner (`runMigrations` / `migrateOnStartup`), the health endpoints, the 404/error handlers and error-code catalog (`ApiError`, `ERROR_STATUS`), server startup (`startServer` / `createServer`: plain HTTP, or HTTPS with TLS 1.2 minimum when given a certificate, plus graceful shutdown), required-environment helpers, the shared RS256 access-token verifier and its `requireAccessToken` / `optionalAccessToken` middleware, and the `X-Internal-Key` check (`requireInternalKey`) and header builder (`internalHeaders`) for internal routes (SDD §4.5.2). Test stubs, a test RSA key pair / token signer, and `createMigratedPGlite` (an in-memory database built by the services' migrations) live in `@ecommerce/shared/testing`.

| Service | Dev container port | Container port |
|---|---|---|
| gateway | 3000 | 3000 |
| auth | 3001 | 3000 |
| product-search | 3002 | 3000 |
| cart | 3003 | 3000 |
| checkout | 3004 | 3000 |
| web | 3005 | 3000 |

Every service exposes `GET /health` (liveness: the process is up) and `GET /ready` (readiness: it can reach the database; `503` if not). The gateway has no database, so its `/ready` describes only its own process.

The gateway also exposes `GET /health/services`: it checks every other service's (auth, product-search, cart, checkout, and web) `/health` and `/ready` in parallel (2s timeout each) and returns `200` with `"status": "ok"` if all are live and ready, or `503` with `"status": "degraded"` if any aren't. Either way the JSON body lists each service's `live`, `ready`, `latencyMs`, and (when unhealthy) `error`. It is deliberately separate from the gateway's own `/health`, so an outage elsewhere never makes the gateway itself look dead.

## The API Gateway
The gateway (SDD §4.5.1) is the only public entry point. It serves the API under `/api` and the storefront's pages everywhere else, and forwards nothing else:

| Path | Service | Forwarded as |
|---|---|---|
| `/api/auth`, `/api/auth/*` | auth | `/auth`, `/auth/*` |
| `/api/products`, `/api/products/*`, `/api/categories`, `/api/categories/*` | product-search | `/products/*`, `/categories/*` |
| `/api/cart`, `/api/cart/*` | cart | `/cart`, `/cart/*` |
| `/api/checkout`, `/api/checkout/*`, `/api/orders`, `/api/orders/*` | checkout | `/checkout/*`, `/orders/*` |
| any other path, `GET`/`HEAD` only (`/`, `/assets/*`, ...) | web (`WEB_URL`) | unchanged |

The API is only under `/api` (a bare `/cart` is a page path, not the Cart API), so the storefront's page paths never collide with API paths.

- **Forwarded:** the method, path, query string, and raw body, plus the `Authorization`, `X-Cart-Session-Token`, `Idempotency-Key`, and `Content-Type` headers, and `X-Forwarded-For` with the client's IP appended. No other request header is forwarded (a client-supplied `X-Internal-Key` never reaches a service).
- **Passed back:** the status, body, and the `Content-Type`, `Location`, `X-Cart-Session-Token`, `Idempotent-Replayed`, and `Server-Timing` headers.
- `/internal/*`, `/api/internal/*`, any other `/api` path, and any non-`GET`/`HEAD` request outside `/api` are never routed: `404 RESOURCE_NOT_FOUND`. Paths are normalized first, so `/api/auth/../internal/...` can't sneak through.
- A service that can't be reached (or doesn't answer within 30 s) gives `502 DEPENDENCY_UNAVAILABLE` in the usual error envelope. A request body over 1 MB gets `400 VALIDATION_ERROR` without being forwarded.
- **Rate limiting:** each source IP may make `RATE_LIMIT_MAX` (default `100`) API requests per `RATE_LIMIT_WINDOW_MS` (default `60000`) -- one budget shared by every `/api` route, whichever service it goes to; beyond that, `429 RATE_LIMITED` with `Retry-After`. Every API response carries `RateLimit-Limit`, `RateLimit-Remaining`, and `RateLimit-Reset`. The storefront's pages and files, `/health`, `/ready`, `/health/services`, and unrouted paths are not limited. Counters are in memory (one gateway replica).
- **CORS:** any origin; `X-Cart-Session-Token` is exposed to browser scripts so the web client can keep the guest cart token.
- **TLS:** when `TLS_CERT_PATH` and `TLS_KEY_PATH` point at a PEM certificate and key, the gateway serves https only, TLS 1.2 or higher (plain HTTP on that port is refused). With neither set it serves plain HTTP -- development only; setting just one is a startup error. `npm run certs:generate` creates a self-signed development certificate in the git-ignored `.devcontainer/certs/` and points `services/gateway/.env` at it, so `npm run dev` then serves `https://localhost:3000` (use `curl --cacert .devcontainer/certs/gateway-cert.pem`, or `-k`). Delete the `TLS_*` lines from `services/gateway/.env` to go back to HTTP. The dev deployment and the kind cluster serve plain HTTP.

Root scripts cover the whole repo: `npm test` runs every workspace's tests, `npm run typecheck` checks them all, and `npm run dev` / `start` / `build` / `serve` run the gateway. To target one workspace, add `-w`, e.g. `npm test -w @ecommerce/shared`. A service reads its `.env` from its own folder (e.g. `services/gateway/.env`).

# Docker Images
One `Dockerfile` at the repo root builds every service; pick one with `SERVICE` (a folder name under `services/`):

`docker build --build-arg SERVICE=auth -t ecommerce/auth .`

Images run the TypeScript source directly on Node 24 (no build step), as the unprivileged `node` user, listening on port 3000. They include a Docker `HEALTHCHECK` against `/health`. Configure the database with the standard `PG*` variables (`PGHOST`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` are required), and pass `JWT_PUBLIC_KEY`, `JWT_PRIVATE_KEY` (Auth only), and `INTERNAL_API_KEY` as each service's README lists.

The `web` image is the exception: a build stage runs `vite build` to bundle the storefront's pages, and the image holds only the result (`dist/`), the small server that serves it, and its production dependencies. It needs no database or keys.

# Integration: the Local Dev Deployment
Unit tests and single-service work happen in the dev container (`npm test`, `npm run dev -w @ecommerce/<name>`). To test services together, run every service in its own container, built from the same `Dockerfile` that CI and Kubernetes use:

<<<<<<< HEAD
- `npm run integrate` -- starts the dev deployment: checks `.devcontainer/.env` has the database credentials and keys (run `npm run keys:generate` first), makes sure postgres is up, recreates the `integrationdb` database from `initdb.sql` and the services' migrations, builds and starts all five service containers, waits until they're healthy, and prints each one's `/health` and `/ready`. Safe to re-run after code changes: it rebuilds what changed and resets `integrationdb`.
- `npm run integrate:keep` -- the same, but **keeps** `integrationdb` and its data (accounts, carts, orders): it's created only if missing, and only new migrations are applied. Use it for everyday work; use `npm run integrate` for a clean start (e.g. before `npm run test:integration`, or after editing a migration that already ran).
=======
- `npm run integrate` -- starts the dev deployment: checks `.devcontainer/.env` has the database credentials and keys (run `npm run keys:generate` first), makes sure postgres is up, recreates the `integrationdb` database from `initdb.sql` and the services' migrations, builds and starts all six service containers (the five backend services and the web storefront), waits until they're healthy, and prints each one's `/health` and `/ready`. Safe to re-run after code changes: it rebuilds what changed and resets `integrationdb`.
>>>>>>> origin/main
- `npm run integrate:status` -- shows the containers and each service's `/health` and `/ready`.
- `npm run integrate:logs` -- follows all services' logs; `npm run integrate:logs -- auth cart` for specific ones.
- `npm run integrate:down` -- stops and removes the six containers. Postgres, the dev container, and `integrationdb` (for inspecting after a run) are left alone.

While it's up, reach services by name from the dev container (`curl http://gateway:3000/health`, `curl http://auth:3000/ready`, ...). Only the gateway is published to the host, at `http://localhost:8080`: open it in a browser for the storefront, or call the API under `http://localhost:8080/api`. The gateway finds the services through `AUTH_URL`, `PRODUCT_SEARCH_URL`, `CART_URL`, `CHECKOUT_URL`, and `WEB_URL` (the storefront's pages); they default to the dev-container ports, and the dev deployment sets them to `http://<name>:3000`. Cart calls Product Search through `PRODUCT_SEARCH_URL`, and Checkout calls Auth and Cart through `AUTH_URL` and `CART_URL`. The gateway gets no database settings (it has no database), and its rate limit from `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` (defaults 100 per 60000 ms; override them in `.devcontainer/.env`). Auth runs with `TRUST_PROXY=uniquelocal`, so its per-IP login lockout sees the client IP the gateway appends to `X-Forwarded-For` rather than the gateway's own. Caveat: `uniquelocal` trusts every private-address hop, so a client that itself connects from a private network (including from the host through Docker's port mapping) can put any IP it likes in `X-Forwarded-For` and dodge the per-IP lockout; a production deployment should set `TRUST_PROXY` to the gateway's address or hop count instead (SDD §4.5.1). Docker Compose passes each domain service the database credentials (as `PG*` and its `<SERVICE>_DB_URL`) and the keys it needs from `.devcontainer/.env`: `JWT_PRIVATE_KEY` to Auth only, `JWT_PUBLIC_KEY` to Auth, Cart, and Checkout, and `INTERNAL_API_KEY` to Auth, Product Search, Cart, and Checkout.

The containers use their own database, `integrationdb`, on the same postgres server, so integration runs never touch `devdb`. Inspect it with `psql -d integrationdb`.

`curl http://gateway:3000/health/services` shows every service's state at once.

**Integration tests:** with the dev deployment up, `npm run test:integration` runs the suite in `integration/` -- real HTTP calls through the deployed gateway: its health, `/health/services` reporting all five services live and ready, `/internal/*` returning 404, the storefront page and its script served from `/`, and two end-to-end flows (register, log in, search, add to the cart, check out, view the order; and a guest checkout using the `X-Cart-Session-Token` the gateway passes back). Each run registers a fresh user and places two orders, about 25 requests -- well under the gateway's rate limit, unless you re-run it many times within a minute. It's separate from `npm test`, which stays unit-only and needs no containers. Point it at a different gateway with `GATEWAY_URL`.

**Demoing a degraded service:** use `docker pause e-commerce_devcontainer-cart-1` (and `docker unpause ...` afterwards) -- `/health/services` then reports only cart as timed out, with a `503`. Avoid `docker stop` for this: a stopped container's name disappears from Docker's network DNS, and lookups for it take 5-8s to fail, which also stalls lookups for the *other* services made at the same moment, so healthy services can show as timed out too. That's a Docker Compose quirk only; in Kubernetes a Service name keeps resolving while its pods are down.

These containers are the `integration` profile in `.devcontainer/docker-compose.yml`, so opening or rebuilding the dev container still starts only `app` and `postgres`.

# Kubernetes: the Local Cluster
To run all seven containers (the six services, including the web storefront, plus Postgres) in a real Kubernetes cluster on your laptop, use [kind](https://kind.sigs.k8s.io/). From Git Bash (on Windows) or a terminal on your laptop, not the dev container:

- `bash k8s/up.sh` -- creates the cluster if needed, generates the cluster's secrets on the first deploy (database password, JWT key pair, internal API key; never committed), builds and deploys everything, and resets the database. The storefront is then at `http://localhost:8081`, and the API at `http://localhost:8081/api`.
- `bash k8s/status.sh`, `bash k8s/reset-db.sh`, `bash k8s/down.sh` -- check it, reset the database, or delete the cluster.

See [k8s/README.md](k8s/README.md) for prerequisites, a walkthrough of each manifest, and troubleshooting.

# Full Deployment Kubernetes

## Building Containers on GHCR
Once code has been merged to the main branch, using the GitHub actions. Initiate the 'Publish images' action to build and push the containers.

## Pulling the containers
Run `k8s/up-ghcr.sh` from root of repo. Have your GitHub username and (classic) personal access token ready. All other commands are the same as the local cluster handling.

## Making your own token to pull down the deployed containers
### In GitHub
- Click on profile image
- Go to settings
- Go to credentials
- Go to 'Tokens (Classic)'
- Give the token 'Packages Read permissions'
- Create token, copy off immediately

## Replacing the Mirror Token
### In GitHub
- Click on profile image
- Go to settings
- Go to credentials
- Go to 'Fine-grain Personal Access Tokens'

### In the Token Creation Form
1) Update Name
2) Update Description
3) Change the resource owner to the organization
4) Select "Only select repositories" and choose the "School_Ecommerce_Mirror"
5) Add permission 'Contents' and switch to 'Read and write'
6) Add permission 'Workflows' and switch to 'Read and write'
7) Create token, copy off immediately

### In GitLab (ECE)
- Go to the Repo
- Go to the Settings > Repository > Mirroring repositories
- Delete the old one and make a new Mirror.
- Use your own user with the Access Token.
- Select "Only protected branches"
- You can refresh to immediately sync, there's button on the settings page

# Running the application
<<<<<<< HEAD
npm run integrate:keep                             # backend in Docker, keeping your data; wait for "Dev deployment is up"
                                                   # (npm run integrate instead for a fresh database: deletes accounts, carts and orders)
GATEWAY_URL=http://gateway:3000 npm run dev:web    # the page; leave this terminal open
=======
npm run integrate                                  # everything in Docker; wait for "Dev deployment is up"
                                                   # then open http://localhost:8080

To work on the pages with live reload instead, keep the deployment up and also run:
GATEWAY_URL=http://gateway:3000 npm run dev:web    # http://localhost:3005; leave this terminal open
>>>>>>> origin/main
