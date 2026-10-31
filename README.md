# E-commerce Website
[STUB 'ABOUT' SECTION]

# Get Started

## Initialization
The initial automatic setup has three main parts. 

The first is the automatic setup of the VS Code extensions, which should be seen on the left upon opening the dev container. If you add any extensions, they will not be shared unless added to the dev container file. This can be done by right-clicking an extension and clicking `add to devcontainer.json`.

The second is the dev container workspace. It installs psql (in order to communicate with the database) and runs an `npm install` to install the dependencies in package.json. This will update the package-lock.json and may cause diffs. This is useful so we be know when dependencies have changed in case that causes breaks. There is also a devcontainer-lock.json for the same reason.

The third is the Database. The initialization script keeps running, but now it waits for the database container to spin up before continuing. Once the container is up, `initdb.sql` is run against the database initializing it.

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

## Test the Database by using these Commands
`PGPASSWORD=devpassword psql -h postgres -U devuser -d devdb -c "\dt"`

`PGPASSWORD=devpassword psql -h postgres -U devuser -d devdb`

`SELECT * FROM users;`

`INSERT INTO users (email, username) values ('user@example.com', 'newUser');`

## Test the App by using these Commands
`curl http://localhost:3000/health`

`curl http://localhost:3000/ready`

`curl http://localhost:3000/users`


## Database npm scripts
These run from inside the dev container and require a one-time "Dev Containers: Rebuild Container" after pulling this change (they need the `docker-outside-of-docker` feature, which gives this container access to the host's Docker daemon so it can control the sibling `postgres` container).

- `npm run db:up` -- starts the postgres container (no-op if it's already up) and waits until it's accepting connections.
- `npm run db:down` -- stops the postgres container. The data volume is left intact.
- `npm run db:reset` -- resets `devdb` back to a clean, freshly-initialized state: brings postgres up if it's down, drops and recreates the `devdb` database, then re-runs `initdb.sql` against it (`integrationdb` is not affected). This resets the database itself rather than wiping the underlying volume (equivalent end result, much faster). A true volume wipe is still possible manually if ever needed -- see the comment at the top of `.devcontainer/scripts/db-reset.sh`.

# Repository Layout
This is an npm workspaces monorepo. Run `npm install` once at the root; it links every workspace into `node_modules/@ecommerce/`.

- `services/gateway/` -- the API gateway (`@ecommerce/gateway`), the public entry point.
- `services/auth/`, `services/product-search/`, `services/cart/`, `services/checkout/` -- one service per capability thread, each reached through the gateway (see [Integration Layer](#integration-layer)); each folder's README has its commands.
- `packages/shared/` -- code every service uses (`@ecommerce/shared`): the postgres pool, the `Db` interface, the health endpoints, the 404/error handlers, server startup, and the integration layer (below). Test stubs live in `@ecommerce/shared/testing`.

| Service | Dev container port | Container port |
|---|---|---|
| gateway | 3000 | 3000 |
| auth | 3001 | 3000 |
| product-search | 3002 | 3000 |
| cart | 3003 | 3000 |
| checkout | 3004 | 3000 |

Every service exposes `GET /health` (liveness: the process is up) and `GET /ready` (readiness: it can reach the database; `503` if not).

The gateway also exposes `GET /health/services`: it checks every other service's `/health` and `/ready` in parallel (2s timeout each) and returns `200` with `"status": "ok"` if all are live and ready, or `503` with `"status": "degraded"` if any aren't. Either way the JSON body lists each service's `live`, `ready`, `latencyMs`, and (when unhealthy) `error`. It is deliberately separate from the gateway's own `/health`, so an outage elsewhere never makes the gateway itself look dead.

Root scripts cover the whole repo: `npm test` runs every workspace's tests, `npm run typecheck` checks them all, and `npm run dev` / `start` / `build` / `serve` run the gateway. To target one workspace, add `-w`, e.g. `npm test -w @ecommerce/shared`. A service reads its `.env` from its own folder (e.g. `services/gateway/.env`).

# Integration Layer
How the services talk to clients and to each other. The code is in `packages/shared/src/` (`services.ts`, `service-client.ts`, `auth.ts`) and `services/gateway/src/proxy.ts`.

**Everything goes through the gateway.** Clients only ever call the gateway, and it forwards each public route to the service that owns it:

| Path | Service |
|---|---|
| `/auth/*` | auth |
| `/products*` | product-search |
| `/cart*` | cart |
| `/checkout/*`, `/orders*` | checkout |

Status, headers, and body come back unchanged, so each service's ICD error bodies reach the client as they are. `/internal/*` is never forwarded; it answers `404`. The gateway gives every request an `X-Request-Id` (or keeps the client's), passes it on, and returns it. It also drops any `X-Service-Token` or `X-Forwarded-*` the client sent, and sets `X-Forwarded-*` itself.

**Service-to-service calls are resilient.** Every call one service makes to another goes through `createServiceClient` in `@ecommerce/shared`: the gateway to every service, Cart to Product Search (PCAT-INT-01), and Checkout to Auth (AUTH-INT-01). It gives each call:
- a timeout per attempt (2 s between services, 15 s at the gateway, longer than Checkout's 10 s payment-gateway timeout);
- up to 2 retries with exponential backoff for `GET`/`HEAD`/`OPTIONS` that couldn't reach the service. A timeout or a non-idempotent request (e.g. `POST /checkout/confirm`) is never retried;
- a circuit breaker per service. After 5 consecutive failures, calls fail at once for 30 s, then one trial call goes through. Any HTTP answer, even a `500`, counts as the service being up.

When the gateway gets no answer, the client gets `502 DEPENDENCY_UNAVAILABLE` (unreachable), `504 GATEWAY_TIMEOUT` (too slow), or `503 SERVICE_UNAVAILABLE` with `Retry-After` (circuit open). Each one has `details.service` naming the service. `GET /health/services` shows each service's `circuit` state (`closed`, `open`, or `half-open`).

**Authentication is in one place.** `INTERNAL_CALLERS` in `packages/shared/src/services.ts` lists which service may call which: checkout calls auth and cart, and cart calls product-search. Every `/internal/*` route checks the caller's service token against that list. The client signs a fresh 60-second token for every call (HS256, `SERVICE_JWT_SECRET`, the same in every service) and sends it as `X-Service-Token`. That leaves `Authorization` free for the customer's own token when a call is made on their behalf, as Checkout's saved-address lookup is. Cart and Product Search also still accept the token as `Authorization: Bearer`, as their ICDs specify.

Customer access tokens are checked by `verifyAccessToken` in `@ecommerce/shared`, used by both Cart and Checkout. With `JWT_PUBLIC_KEY` set, a service accepts only the Auth Service's RS256 tokens, so the token from `POST /auth/login` works at every service. Without it, HS256 tokens signed with `JWT_SECRET` are accepted for local development.

| Variable | Used by | Purpose |
|---|---|---|
| `AUTH_URL`, `PRODUCT_SEARCH_URL`, `CART_URL`, `CHECKOUT_URL` | gateway, cart, checkout | Where each service is (defaults: dev-container ports) |
| `SERVICE_JWT_SECRET` | auth, product-search, cart, checkout | Signs and verifies service tokens |
| `JWT_PUBLIC_KEY` | cart, checkout (auth also needs `JWT_PRIVATE_KEY`) | Verifies the Auth Service's access tokens |

Running services one by one in the dev container (`npm run dev:<name>`)? Give each one the same `SERVICE_JWT_SECRET` in its `.env`. To use real Auth tokens there, also copy `JWT_PUBLIC_KEY` from `services/auth/.env` (`npm run keys:generate`) into `services/cart/.env` and `services/checkout/.env`.

# Docker Images
One `Dockerfile` at the repo root builds every service; pick one with `SERVICE` (a folder name under `services/`):

`docker build --build-arg SERVICE=auth -t ecommerce/auth .`

Images run the TypeScript source directly on Node 24 (no build step), as the unprivileged `node` user, listening on port 3000. They include a Docker `HEALTHCHECK` against `/health`. Configure the database with the standard `PG*` variables (e.g. `-e PGHOST=postgres`).

# Integration: the Local Dev Deployment
Unit tests and single-service work happen in the dev container (`npm test`, `npm run dev -w @ecommerce/<name>`). To test services together, run every service in its own container, built from the same `Dockerfile` that CI and Kubernetes use:

- `npm run integrate` -- starts the dev deployment: creates the JWT signing key pair if `.devcontainer/.env` doesn't have one yet (`npm run keys:generate`), makes sure postgres is up, recreates the `integrationdb` database from `initdb.sql`, builds and starts all five service containers, waits until they're healthy, and prints each one's `/health` and `/ready`. Safe to re-run after code changes: it rebuilds what changed and resets `integrationdb`.
- `npm run integrate:status` -- shows the containers and each service's `/health` and `/ready`.
- `npm run integrate:logs` -- follows all services' logs; `npm run integrate:logs -- auth cart` for specific ones.
- `npm run integrate:down` -- stops and removes the five containers. Postgres, the dev container, and `integrationdb` (for inspecting after a run) are left alone.

While it's up, reach services by name from the dev container (`curl http://gateway:3000/health`, `curl http://auth:3000/ready`, ...). Only the gateway is published to the host, at `http://localhost:8080`. The gateway finds the services through `AUTH_URL`, `PRODUCT_SEARCH_URL`, `CART_URL`, and `CHECKOUT_URL`; they default to the dev-container ports, and the dev deployment sets them to `http://<name>:3000`.

The containers use their own database, `integrationdb`, on the same postgres server, so integration runs never touch `devdb`. Inspect it with `PGPASSWORD=devpassword psql -h postgres -U devuser -d integrationdb`.

`curl http://gateway:3000/health/services` shows every service's state at once.

**Integration tests:** with the dev deployment up, `npm run test:integration` runs the suite in `integration/`. Everything is real HTTP against the deployed containers. It's separate from `npm test`, which stays unit-only and needs no containers. Point it at a different gateway with `GATEWAY_URL`.
- `deployment.test.ts` -- the gateway is live and ready, `/health/services` reports all four services live and ready, and `/users` serves the seeded `integrationdb`.
- `e2e.test.ts` -- end-to-end customer journeys through the gateway, so every service-to-service hop is real:
  - a customer registers, logs in, browses, adds to their cart (Cart calls Product Search), checks out with a saved address (Checkout calls Auth), and sees the order;
  - a guest checks out;
  - service errors, payment declines, and idempotent replays reach the client intact;
  - `/internal/*` isn't exposed;
  - each `/internal/*` route rejects callers without the right service token. These are called directly, so they're skipped when only the gateway can be reached.

Each run registers new users, so it can be repeated. Each run also uses up a little stock; `npm run integrate` resets it.

**Demoing a degraded service:** use `docker pause e-commerce_devcontainer-cart-1` (and `docker unpause ...` afterwards) -- `/health/services` then reports only cart as timed out, with a `503`. Avoid `docker stop` for this: a stopped container's name disappears from Docker's network DNS, and lookups for it take 5-8s to fail, which also stalls lookups for the *other* services made at the same moment, so healthy services can show as timed out too. That's a Docker Compose quirk only; in Kubernetes a Service name keeps resolving while its pods are down.

These containers are the `integration` profile in `.devcontainer/docker-compose.yml`, so opening or rebuilding the dev container still starts only `app` and `postgres`.

# Kubernetes: the Local Cluster
To run all six containers (the five services plus Postgres) in a real Kubernetes cluster on your laptop, use [kind](https://kind.sigs.k8s.io/). From Git Bash (on Windows) or a terminal on your laptop, not the dev container:

- `bash k8s/up.sh` -- creates the cluster if needed, builds and deploys everything, and resets the database. The gateway is then at `http://localhost:8081`.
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