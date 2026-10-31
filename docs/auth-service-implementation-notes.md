# FreshCart Auth Service — Implementation Notes

> **Purpose of this file:** This is a trimmed excerpt of the FreshCart Auth
> Service ICD (v1.0), covering only §4.2–§7 — the material with **no
> equivalent in `FreshCart_AuthService_openapi.yaml`**. The OpenAPI spec is
> the source of truth for every endpoint's path, method, request/response
> schema, and status codes; read it alongside this file. This file is the
> source of truth for the database schema, JWT scheme, password/lockout
> policy, the Notification Component contract, the internal address-lookup
> interface, and the security rules an implementation must satisfy.
>
> Full traceability (FR-x.x / STP TC-x IDs) is preserved in the parent ICD;
> this file keeps only the identifiers needed to cross-reference it, not the
> traceability matrix or approval page.

---

## 1. Database Schema (PostgreSQL, "auth" schema, Docker)

The Auth Service owns and exclusively accesses a dedicated `auth` schema
within the shared, Dockerized PostgreSQL instance. No other microservice
connects to this schema directly. Connect over TCP with a standard
PostgreSQL client library (e.g. `pg`), with connection settings supplied
via the standard `PG*` environment variables (`PGHOST`, `PGPORT`, `PGUSER`,
`PGPASSWORD`, `PGDATABASE`), like every other service — never hard-coded.

| Table | Key Columns | Purpose / Notes |
|---|---|---|
| `users` | `id` (PK, UUID), `email` (unique), `password_hash`, `display_name`, `email_verified`, `contact_phone`, `created_at` | Primary identity record. `password_hash` is a salted cryptographic hash (see §4 below); plaintext passwords are never persisted. |
| `addresses` | `id` (PK, UUID), `user_id` (FK → `users.id`), `line1`, `line2`, `city`, `region`, `postal_code`, `country`, `is_default` | Saved shipping addresses. Retrieved internally by the Checkout/Order Service via the internal address-lookup interface (§3 below). |
| `email_verification_tokens` | `token` (PK), `user_id` (FK), `expires_at`, `used_at` (nullable) | Backs registration + email verification. A non-null `used_at` causes subsequent verification attempts to return `TOKEN_EXPIRED`. |
| `password_reset_tokens` | `token` (PK), `user_id` (FK), `expires_at`, `used_at` (nullable) | Backs password reset request/confirm, enforcing single-use, time-limited reset tokens. |
| `refresh_tokens` | `jti` (PK), `user_id` (FK), `issued_at`, `expires_at`, `revoked_at` (nullable) | Backs refresh/logout. Logout sets `revoked_at`; the refresh endpoint rejects any token whose `jti` is revoked or expired. |
| `auth_failure_counters` | `account_key` (PK: `user_id` or normalized email), `source_ip`, `failure_count`, `locked_until` (nullable) | Backs login lockout/throttling, keyed by **both** account and source IP (dual-mitigation design — see §5 below). |

**Transactional requirements:**
- A password reset (password update + refresh-token revocation) must occur atomically.
- A login-failure recording (counter increment + lockout evaluation) must occur atomically.

---

## 2. JWT Issuance and Verification

The Auth Service is the **sole issuer** of access and refresh tokens.
Verification is performed **locally and statelessly** by every service that
needs an authenticated context (Auth Service, Cart Service, Checkout/Order
Service) via a shared JWT verification library — this is an in-process
check, not a network call back to the Auth Service.

| Attribute | Value |
|---|---|
| Signing algorithm | **RS256** (asymmetric). The Auth Service holds the private signing key; the public verification key is distributed to consuming services via the `JWT_PUBLIC_KEY` environment variable. |
| Access token lifetime | **900 seconds (15 minutes)**, configurable via environment variable. |
| Refresh token lifetime | **604,800 seconds (7 days)**, configurable via environment variable. |
| Verification steps (every consumer) | 1) Verify signature against `JWT_PUBLIC_KEY`. 2) Verify `exp` has not passed. 3) Verify `token_type` matches what's expected for the endpoint (`access` vs. `refresh`). 4) For resource-scoped requests, compare the `sub` claim to the resource's owning `user_id` (IDOR control — see §5). |

### Access token claims
| Claim | Type | Description |
|---|---|---|
| `sub` | string (UUID) | Authenticated user's id. |
| `email` | string | User's email at time of issuance. |
| `email_verified` | boolean | Mirrors `users.email_verified` at time of issuance. |
| `token_type` | string | Fixed value `"access"`. |
| `iat` | integer (Unix epoch seconds) | Issued-at time. |
| `exp` | integer (Unix epoch seconds) | Expiration time (15 min after `iat` by default). |
| `jti` | string | Unique token identifier. |
| `iss` | string | Fixed value `"freshcart-auth-service"`. |

### Refresh token claims
| Claim | Type | Description |
|---|---|---|
| `sub` | string (UUID) | Authenticated user's id. |
| `token_type` | string | Fixed value `"refresh"`. |
| `iat` | integer (Unix epoch seconds) | Issued-at time. |
| `exp` | integer (Unix epoch seconds) | Expiration time (7 days after `iat` by default). |
| `jti` | string | Unique token identifier — persisted in `refresh_tokens` to support revocation on logout. |
| `iss` | string | Fixed value `"freshcart-auth-service"`. |

Service-to-service calls (e.g. the Checkout/Order Service's address lookup,
§3 below) use the **same bearer-JWT scheme**, applied uniformly across the
client-facing and internal trust boundaries.

---

## 3. Internal Interfaces (not exposed through the API Gateway)

### 3.1 Auth Service → Notification Component (async, fire-and-forget)

Invoked by the Auth Service to send transactional email through the
external Email Delivery Service. **Fire-and-forget with retry** — an email
provider outage must never block or fail the invoking Auth Service request.
This call does **not** return a synchronous success/failure result to the
calling endpoint; delivery failures are logged and retried by the
Notification Component itself and never surface as an Auth Service error
response.

**Call contract — `Notification.send(payload)`:**
```json
{
  "to": "string, recipient email address",
  "template": "EMAIL_VERIFICATION | PASSWORD_RESET",
  "data": {
    "displayName": "string",
    "token": "string",
    "expiresAt": "ISO-8601 datetime"
  }
}
```

| Trigger | Template | Invoking Endpoint |
|---|---|---|
| Successful registration | `EMAIL_VERIFICATION` | `POST /auth/register` |
| Password-reset request for a registered email | `PASSWORD_RESET` | `POST /auth/password-reset/request` |

### 3.2 Checkout/Order Service → Auth Service (saved-address retrieval)

`GET /internal/addresses/{addressId}` — reachable only over the internal
container network. Requires a service-to-service bearer JWT, scoped to the
requesting service and the end user's `sub` claim (forwarded from the
originating client request). Returns the same address shape as the public
`/auth/addresses` endpoints (`id`, `line1`, `line2`, `city`, `region`,
`postalCode`, `country` — no `isDefault` field). This lets the Checkout/Order
Service populate an order's shipping address without duplicating address
data or bypassing the Auth Service's ownership of the `addresses` table.

As implemented: the calling service's own token goes in `X-Service-Token`
(HS256, signed with `SERVICE_JWT_SECRET`, `sub: "checkout"`; only the
callers listed for `auth` in `INTERNAL_CALLERS`, `packages/shared/src/services.ts`,
are accepted), and the end user's access token in `Authorization: Bearer`.
The service token is checked first.

Error responses: `401 UNAUTHORIZED` (invalid/expired/wrong-issuer service
JWT), `403 FORBIDDEN` (address not owned by the forwarded `sub` claim),
`404 RESOURCE_NOT_FOUND`.

---

## 4. Password Complexity Policy

Applied at registration and at password-reset confirmation:

- Minimum length: **8 characters**.
- Must contain at least one uppercase letter, one lowercase letter, one numeral, and one symbol.
- Must **not** contain the user's email (local part) or display name as a substring, case-insensitive.

---

## 5. Login Lockout / Throttling Policy

- Lock or throttle further login attempts after **3 consecutive failures**.
- Track failures **per account and per source IP** (dual-mitigation — a
  counter keyed only by account, or only by IP, is not sufficient).
- The login failure response must be **identical** whether the email or the
  password was incorrect — never disclose which field was wrong.
- Successful login resets the failure counter (both keys).

---

## 6. Error Code Catalog

Every Auth Service interface returns errors in this envelope:

```json
{
  "error": {
    "code": "STRING_ERROR_CODE",
    "message": "Human-readable description",
    "details": {}
  }
}
```

Internal implementation details (stack traces, raw DB error text) are never
included in `details`.

| HTTP Status | Error Code | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` | One or more request fields failed format or business-rule validation. |
| 401 | `UNAUTHORIZED` | No valid bearer access token was presented. |
| 401 | `INVALID_CREDENTIALS` | Login failed; deliberately does not indicate which of email/password was wrong. |
| 401 | `TOKEN_INVALID` | A JWT failed signature/structural validation, or has been revoked. |
| 401 | `TOKEN_EXPIRED` | A JWT has passed its expiration time. |
| 403 | `FORBIDDEN` | The authenticated subject is not the owner of the requested resource (IDOR control). |
| 404 | `RESOURCE_NOT_FOUND` | The requested resource identifier does not exist. |
| 409 | `EMAIL_ALREADY_EXISTS` | Registration was attempted with an email already on file. |
| 410 | `TOKEN_EXPIRED` | A single-use verification or reset token has already been consumed. |
| 423 | `ACCOUNT_LOCKED` | The account or source IP is temporarily locked after repeated authentication failures. |
| 429 | `RATE_LIMITED` | Client exceeded the permitted request rate (general API Gateway control). |
| 500 | `INTERNAL_ERROR` | Unexpected server-side failure; no implementation detail disclosed. |

---

## 7. Security Rules an Implementation Must Satisfy

**Transport & credential security**
- All interfaces require HTTPS/TLS 1.2+; plaintext connections are rejected at the API Gateway.
- Passwords are never transmitted in a response body, logged, or stored other than as a salted cryptographic hash.
- JWTs are signed with an asymmetric key pair held exclusively by the Auth Service; consumers hold only the public key.
- No full payment card data passes through or is stored by the Auth Service.

**Authorization / IDOR controls**
- Every resource-scoped endpoint (profile, addresses, and the internal address lookup) must compare the JWT's `sub` claim to the resource's owning `user_id` **before** returning or modifying any data.
- A request for another user's resource returns `403 FORBIDDEN` **without disclosing whether the resource exists**.

**Input validation / injection mitigation**
- Validate all request bodies server-side against their schemas before use in any query.
- Use parameterized queries exclusively for all `auth` schema access.

**Brute-force / enumeration mitigations**
- Login locks/throttles after 3 consecutive failures, tracked per account **and** per source IP (§5).
- Login never discloses which of email/password was incorrect.
- Password-reset request returns an **identical response** whether or not the submitted email is registered — never reveal account existence.

---

## How to use this file with `openapi.yaml`

- `openapi.yaml` → what each endpoint's request/response looks like on the wire.
- This file → what has to be true behind that wire contract (schema, token scheme, policy constants, error semantics, security invariants) to implement it correctly.

When generating routes, both files together are sufficient to implement the
Auth Service without needing the full ICD or the SRS.
