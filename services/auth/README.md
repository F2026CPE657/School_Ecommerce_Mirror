# Authentication service
Capability thread: **Authentication**. Registers users, logs them in, and issues the tokens other services trust.

Package `@ecommerce/auth`. Same shape as every service:

- `src/app.ts` -- `createApp(db)` builds the Express app. Add routes between the health router and the 404 handler. Dependencies are injected so tests can stub them (see `@ecommerce/shared/testing`).
- `src/server.ts` -- starts the app. Default port **3001** in the dev container; `3000` inside its container.
- `test/` -- Vitest tests:
  - `stp-accounts.test.ts` -- STP v1.1 §13.1 (TC-ACC-*)
  - `stp-security.test.ts` -- the other STP cases the Auth Service owns (TC-INT, TC-SEC, TC-REL, TC-DB, TC-CHK-006)
  - `beyond-stp.test.ts` -- behavior the Auth ICD (`docs/icd/auth-service.md`) or `docs/AuthService_openapi.yaml` require but no STP case covers
  - These run the real SQL against [PGlite](https://pglite.dev) -- the PostgreSQL engine compiled to WebAssembly, running inside the test process -- so they need no database server and pass anywhere `npm test` runs, including the GitLab pipeline. Each file gets a fresh in-memory database built from `.devcontainer/initdb.sql`.

## Commands (from the repo root)
- `npm run dev -w @ecommerce/auth` -- run it in the dev container with reload on save
- `npm test -w @ecommerce/auth` -- run its tests
- `curl localhost:3001/health` (liveness) / `curl localhost:3001/ready` (can reach the database)
- `auth.http` -- every endpoint as a clickable request, for manual testing with the REST Client extension (setup steps at the top of the file)
- `docker build --build-arg SERVICE=auth -t ecommerce/auth .` -- build its image

Code shared with other services belongs in `packages/shared/`, not here.
