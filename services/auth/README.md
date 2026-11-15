# Authentication service
Capability thread: **Authentication**. Registers users, logs them in, and issues the tokens other services trust.

Package `@ecommerce/auth`. Same shape as every service:

- `src/app.ts` -- `createApp(db, { config, notifier })`, the composition root: builds the Express app and wires the layers below (SDD §2.1, SRS §3.6.4: routing → business logic → data access). It holds no logic of its own. Dependencies are injected so tests can stub them (see `@ecommerce/shared/testing`). It re-exports `configFromEnv`, `ISSUER`, the `Notifier` types, and `consoleNotifier` for `server.ts` and the tests.
- `src/routes/` -- Express routers only: read the request, call a service, write the response.
  - `auth.ts` -- AUTH-EXT-01..07 (register, verify, login, refresh, logout, password reset)
  - `profile.ts` -- AUTH-EXT-08/09; `addresses.ts` -- AUTH-EXT-10..13; `internal.ts` -- AUTH-INT-01 (`X-Internal-Key`)
  - `access.ts` -- the bearer access-token middleware (shared verifier, Auth's SDD §5.4 codes) and `authClaims`
- `src/services/` -- business rules: `accounts.ts` (registration, email verification), `sessions.ts` (login, lockout, refresh, logout), `passwords.ts` (reset request/confirm), `profile.ts` (verified-email gate, profile update), `addresses.ts` (ownership → uniform 403, saved-address CRUD and the internal lookup); `context.ts` holds the shared `{db, config, notifier}` type and the `User`/`Address` response shapes.
- `src/repositories/` -- every SQL statement: `users.ts`, `addresses.ts`, `tokens.ts` (refresh, email-verification, and password-reset tokens), `lockout.ts` (`auth_failure_counters`), `query.ts` (row helper).
- `src/config.ts` -- `configFromEnv()` and `AuthConfig` (see Configuration below).
- `src/tokens.ts` -- RS256 signing of access and refresh tokens, refresh-token verification, and the opaque one-time tokens (and their SHA-256 hashes).
- `src/validation.ts` -- request-body readers (one per request schema), the FR-1.4 password policy, the one-time-token and address-id checks.
- `src/errors.ts` -- the service's `ApiError` factories (Auth ICD Table 6-1); `src/notifier.ts` -- the Notification Component port and its console stub.
- `src/address-rules.ts` -- saved-address field rules (Auth ICD Table 5-5): the ISO 3166-1 alpha-2 allow-list and per-country postal-code formats (US, CA, GB; any other country `^[A-Za-z0-9 -]{3,10}$`). A `PUT /auth/addresses/{id}` is checked against the merged country and postal code.
- `src/server.ts` -- starts the app. Default port **3001** in the dev container; `3000` inside its container.
- `test/` -- Vitest tests:
  - `stp-accounts.test.ts` -- STP v1.1 §13.1 (TC-ACC-*)
  - `stp-security.test.ts` -- the other STP cases the Auth Service owns (TC-INT, TC-SEC, TC-REL, TC-DB, TC-CHK-005/006)
  - `beyond-stp.test.ts` -- behavior the Auth ICD (`docs/icd/auth-service.md`) or `docs/openapi/auth-service.yaml` require but no STP case covers
  - These run the real SQL against [PGlite](https://pglite.dev) -- the PostgreSQL engine compiled to WebAssembly, running inside the test process -- so they need no database server and pass anywhere `npm test` runs, including the GitLab pipeline. Each file gets a fresh in-memory database with the `auth` schema built by the service's own migrations (`createMigratedPGlite` in `@ecommerce/shared/testing`). `schema.test.ts` checks the schema's constraints.

## Database
The service owns the `auth` schema (Auth ICD §4.2): `users`, `addresses`, `email_verification_tokens`, `password_reset_tokens`, `refresh_tokens`, `auth_failure_counters`. They are created by its migrations in `migrations/` (`001_create_auth_tables`), which the service applies itself at startup before it listens (applied versions are in `auth.schema_migrations`); `npm run db:migrate` applies them on demand. The code still names its tables `auth.<table>`; the connection's `search_path` is `auth` as well.

## Configuration
Read once at startup (`configFromEnv` in `src/config.ts`); the service refuses to start if a required value is missing. `npm run keys:generate` writes the keys to `services/auth/.env` for `npm run dev:auth`.

| Variable | Required | Meaning |
|---|---|---|
| `AUTH_DB_URL` | no | The service's own connection string, e.g. `postgres://user:pass@host:5432/db`. When unset, the `PG*` variables below are used. Either way every connection's `search_path` is set to the `auth` schema (then `public`). |
| `PGHOST`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` (`PGPORT`, default 5432) | unless `AUTH_DB_URL` is set | Database connection (`createPool`, no built-in credentials). The dev container gets them from `.devcontainer/.env`. |
| `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY` | yes | PEM RSA key pair (literal `\n` escapes allowed). Auth alone signs tokens (RS256) with the private key; it verifies access tokens with the public key through the shared verifier in `packages/shared` (SDD §4.5.2), like every other service. |
| `ALLOW_EPHEMERAL_KEYS` | no (default `false`) | `true` lets a missing key pair fall back to a throwaway one, valid for this process only (tests and local experiments only). |
| `INTERNAL_API_KEY` | yes | The `X-Internal-Key` that callers of `/internal/*` must send. |
| `TRUST_PROXY` | no (default `false`) | Express `trust proxy`. Unset, empty, or `false` ignores `X-Forwarded-For`, so a client can't spoof its source IP for the per-IP lockout (FR-1.14); `true` trusts every hop; any other value (an address/subnet list, a hop count, `uniquelocal`) is passed to Express as is. Docker Compose and k8s set `uniquelocal`, so the client IP the Gateway appends to `X-Forwarded-For` is used. Caveat: `uniquelocal` trusts every private-network hop, so a client on that network that can reach Auth directly can spoof `X-Forwarded-For`; in production set it to the Gateway's address or hop count (Auth ICD §7.4). |
| `ACCESS_TOKEN_TTL_SECONDS` (900), `REFRESH_TOKEN_TTL_SECONDS` (604800), `EMAIL_VERIFICATION_TTL_SECONDS` (86400), `PASSWORD_RESET_TTL_SECONDS` (3600), `MAX_LOGIN_FAILURES` (3), `LOCKOUT_SECONDS` (900), `BCRYPT_ROUNDS` (12) | no | Token lifetimes, lockout policy, bcrypt cost. The service refuses to start unless `REFRESH_TOKEN_TTL_SECONDS` is greater than `ACCESS_TOKEN_TTL_SECONDS` (FR-1.11). |

## Error behavior worth knowing (Auth ICD §4.1, §6, §7.2)
- Access-token failures follow SDD §5.4: `401 UNAUTHORIZED` when no bearer token is presented, `TOKEN_INVALID` when it is malformed, wrongly signed, or not an access token, `TOKEN_EXPIRED` when it has expired.
- `GET`/`PUT /auth/profile` return `403 EMAIL_NOT_VERIFIED` until the email is verified (FR-1.6). `users.email_verified` is read on every request, so a token issued before verification works afterwards without a refresh. Login and the address endpoints don't require verification.
- `POST /auth/verify` and `POST /auth/password-reset/confirm`: a missing, non-string, empty, or over-long (more than 512 characters) `token` is `400 ONE_TIME_TOKEN_INVALID`, never `VALIDATION_ERROR`; unknown is `400 ONE_TIME_TOKEN_INVALID`; expired or used is `410 ONE_TIME_TOKEN_EXPIRED`.
- `POST /auth/refresh` and `/auth/logout`: a `refreshToken` that is missing or not a string is `400 VALIDATION_ERROR`; any other unusable refresh token is `401 TOKEN_INVALID` (expired: `TOKEN_EXPIRED` on refresh; logout accepts and revokes an expired one).
- Address ids (`/auth/addresses/{id}` and AUTH-INT-01): a malformed id, an address that doesn't exist, and another user's address all get the same `403 FORBIDDEN`; the service never returns 404 for them.
- `PUT /auth/profile` returns the full profile, the same `User` shape as `GET` and as the `user` in the register and login responses. `contactPhone` may be `null` (clears it); otherwise, trimmed, at most 32 characters matching `^\+?[0-9][0-9 ()\-.]{2,31}$`.
- Field validation failures are `400 VALIDATION_ERROR` "One or more fields are invalid." with `details: {fields: {<name>: <message>}}` listing every failed field; a body that isn't a JSON object, or can't be parsed (or is over 16 KB), is `400 VALIDATION_ERROR` with `details: {}`. String fields are trimmed first. Login rejects an empty or over-254-character email and an empty or over-256-character password with `400` (not counted as a failed login). Address `country` is accepted in any case and stored upper-case; `line2` may be `null`.
- A still-valid access token whose account no longer exists: `GET`/`PUT /auth/profile` → `401 UNAUTHORIZED`; address list → empty; address update/delete and AUTH-INT-01 → `403 FORBIDDEN`; adding an address → `401 UNAUTHORIZED`; logout → `401 TOKEN_INVALID` (Auth ICD §6).

## Internal route
`GET /internal/auth/addresses/{addressId}` (AUTH-INT-01, Auth ICD §4.5) -- the Checkout Service's saved-address lookup. Requires `X-Internal-Key: <INTERNAL_API_KEY>` (missing or wrong: `401 UNAUTHORIZED`) and the customer's forwarded `Authorization: Bearer <accessToken>`; returns the address only if the token's user owns it (otherwise the uniform `403 FORBIDDEN`). Never routed by the API Gateway.

## Commands (from the repo root)
- `npm run dev -w @ecommerce/auth` -- run it in the dev container with reload on save
- `npm test -w @ecommerce/auth` -- run its tests
- `curl localhost:3001/health` (liveness) / `curl localhost:3001/ready` (can reach the database)
- In the integration stack (`npm run integrate`) clients reach the public `/auth/*` routes through the API Gateway at `http://localhost:8080/api` (HTTPS only when the Gateway has `TLS_CERT_PATH`/`TLS_KEY_PATH`), e.g. `curl -X POST localhost:8080/api/auth/login -H 'Content-Type: application/json' -d '{"email":"…","password":"…"}'`. The Gateway rate-limits per source IP (one budget across all routed endpoints, `429 RATE_LIMITED`) and never routes `/internal/*`.
- `auth.http` -- every endpoint as a clickable request, for manual testing with the REST Client extension (setup steps at the top of the file)
- `docker build --build-arg SERVICE=auth -t ecommerce/auth .` -- build its image

Code shared with other services belongs in `packages/shared/`, not here.
