# E-commerce Website
[STUB 'ABOUT' SECTION]

# Repository Layout
This is an npm workspaces monorepo. Run `npm install` once at the root; it links every workspace into `node_modules/@ecommerce/`.

- `services/gateway/` -- the API gateway (`@ecommerce/gateway`), the public entry point.
- `services/auth/`, `services/product-search/`, `services/cart/`, `services/checkout/` -- one service per capability thread. Stubs for now (health endpoints only); each folder's README has its commands.
- `packages/shared/` -- code every service uses (`@ecommerce/shared`): the postgres pool, the `Db` interface, the health endpoints, the 404/error handlers, and server startup. Test stubs live in `@ecommerce/shared/testing`.

| Service | Dev container port | Container port |
|---|---|---|
| gateway | 3000 | 3000 |
| auth | 3001 | 3000 |
| product-search | 3002 | 3000 |
| cart | 3003 | 3000 |
| checkout | 3004 | 3000 |

Every service exposes `GET /health` (liveness: the process is up) and `GET /ready` (readiness: it can reach the database; `503` if not).

Root scripts cover the whole repo: `npm test` runs every workspace's tests, `npm run typecheck` checks them all, and `npm run dev` / `start` / `build` / `serve` run the gateway. To target one workspace, add `-w`, e.g. `npm test -w @ecommerce/shared`. A service reads its `.env` from its own folder (e.g. `services/gateway/.env`).

# Docker Images
One `Dockerfile` at the repo root builds every service; pick one with `SERVICE` (a folder name under `services/`):

`docker build --build-arg SERVICE=auth -t ecommerce/auth .`

Images run the TypeScript source directly on Node 24 (no build step), as the unprivileged `node` user, listening on port 3000. They include a Docker `HEALTHCHECK` against `/health`. Configure the database with the standard `PG*` variables (e.g. `-e PGHOST=postgres`).

# Get Started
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
- `npm run db:reset` -- resets `devdb` back to a clean, freshly-initialized state: brings postgres up if it's down, drops and recreates the `devdb` database, then re-runs `initdb.sql` against it. This resets the database itself rather than wiping the underlying volume (equivalent end result, much faster). A true volume wipe is still possible manually if ever needed -- see the comment at the top of `.devcontainer/scripts/db-reset.sh`.

# Initialization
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

# Known TODOs