**Interface Control Document**

for

**FreshCart Auth Service**

*Authentication, Authorization, Account, and Address Interfaces*

Prepared in conformance with IEEE Std 1016-2009 interface-design conventions

Traceable to: FreshCart SRS v1.2, FreshCart SDD v1.2, and FreshCart STP v1.1

Version 1.2 \| Document Status: Draft \| Date: October 11, 2026

# Document Control

| **Version** | **Date** | **Author** | **Description of Change** |
|----|----|----|----|
| 1.0 | 2026-09-14 | Quality Assurance / Architecture Team | Initial draft, derived from FreshCart SRS v1.0, SDD v1.0, and STP v1.0. |
| 1.1 | 2026-10-11 | Quality Assurance / Architecture Team | Aligned with SRS v1.1 and SDD v1.1: uniform 403 FORBIDDEN for missing or non-owned addresses (no 404); saved-address table reserved for Auth (order snapshots moved to Checkout); one HTTP status per error code (ONE_TIME_TOKEN_INVALID / ONE_TIME_TOKEN_EXPIRED introduced); "web client" wording; FR references and RTM rows corrected. |
| 1.2 | 2026-10-11 | Quality Assurance / Architecture Team | Renumbered to SRS v1.2, in which compound functional requirements were split into single requirements and FR-1.14 was removed (cart persistence is now FR-3.5 only). FR references, Traces To rows, and the RTM updated accordingly. STP test case references updated to STP v1.1 numbering. |
| 1.2 (amended) | 2026-10-26 | Development Team | 401 rows of every bearer-authenticated endpoint split into UNAUTHORIZED (missing token) / TOKEN_INVALID / TOKEN_EXPIRED per Table 6-1 and SDD §5.4; 400 VALIDATION_ERROR added to AUTH-EXT-03/04/05; missing or over-long one-time token on AUTH-EXT-02/07 → 400 ONE_TIME_TOKEN_INVALID; Table 5-3 adds 72-byte UTF-8 maximum; §6 states that 500/503 apply to every endpoint and 429 to every Gateway-routed public endpoint; malformed address ids → uniform 403 FORBIDDEN; PUT /auth/profile and the register/login user object return the full User (incl. contactPhone, createdAt); §4.3 internal-credential rule (X-Internal-Key on every internal call, customer credential forwarded only where the receiver enforces ownership); §4.2 auth_failure_counters key scheme and migration-owned schema; logout accepts an expired refresh token. §4.1 no longer says Gateway routing is unbuilt; §4.2 token columns store a SHA-256 hash. Stage E: §4.1 states the Gateway URL/TLS conditions and the request-body validation rules (trimming, VALIDATION_ERROR details form {fields: {name: message}}, non-object/unparseable body); request bodies and error tables give the implemented field limits (email ≤254, login email/password non-empty, password ≤256 characters before the policy, contactPhone format, address field lengths, line2 and contactPhone nullable, country case-insensitive and stored upper-case, per-country postal formats in Table 5-5), AUTH-EXT-07 check order, and the 423 behaviour; §4.3 lists the iss/claim checks; §6 adds the VALIDATION_ERROR example, the per-source-IP rate-limit budget and headers, and the behaviour for an access token whose account no longer exists (401 UNAUTHORIZED on the profile endpoints); Table 6-1 429 row reworded; §7.1 TLS only when TLS_CERT_PATH/TLS_KEY_PATH are set; §7.4 TRUST_PROXY source-IP rule and the uniquelocal spoofing caveat. |

## Table of Contents

- [1. Introduction](#1-introduction)
  - [1.1 Purpose](#11-purpose)
  - [1.2 Scope](#12-scope)
  - [1.3 Definitions, Acronyms, and Abbreviations](#13-definitions-acronyms-and-abbreviations)
  - [1.4 References](#14-references)
  - [1.5 Document Overview](#15-document-overview)
- [2. Interface Overview](#2-interface-overview)
- [3. Interfacing Entities](#3-interfacing-entities)
- [4. Detailed Interface Specifications](#4-detailed-interface-specifications)
  - [4.1 External Interface: Client ↔ Auth Service (via API Gateway)](#41-external-interface-client-auth-service-via-api-gateway)
    - [4.1.1 Base Path and Conventions](#411-base-path-and-conventions)
  - [4.2 Internal Interface: Auth Service ↔ PostgreSQL Database](#42-internal-interface-auth-service-postgresql-database)
  - [4.3 Internal Interface: JWT Issuance and Verification](#43-internal-interface-jwt-issuance-and-verification)
  - [4.4 Internal Interface: Auth Service ↔ Notification Component](#44-internal-interface-auth-service-notification-component)
  - [4.5 Internal Interface: Checkout/Order Service ↔ Auth Service (Saved-Address Retrieval)](#45-internal-interface-checkoutorder-service-auth-service-saved-address-retrieval)
- [5. Data Element Definitions](#5-data-element-definitions)
  - [5.1 Access Token Claims (Table 5-1)](#51-access-token-claims-table-5-1)
  - [5.2 Refresh Token Claims (Table 5-2)](#52-refresh-token-claims-table-5-2)
  - [5.3 Password Complexity Policy (Table 5-3)](#53-password-complexity-policy-table-5-3)
  - [5.4 User Entity (Table 5-4)](#54-user-entity-table-5-4)
  - [5.5 Address Entity (Table 5-5)](#55-address-entity-table-5-5)
- [6. Common Error Response Format and Error Code Catalog](#6-common-error-response-format-and-error-code-catalog)
  - [6.1 Error Code Catalog (Table 6-1)](#61-error-code-catalog-table-6-1)
- [7. Security Considerations](#7-security-considerations)
  - [7.1 Transport and Credential Security](#71-transport-and-credential-security)
  - [7.2 Authorization and IDOR Controls](#72-authorization-and-idor-controls)
  - [7.3 Input Validation and Injection Mitigation](#73-input-validation-and-injection-mitigation)
  - [7.4 Brute-Force and Enumeration Mitigations](#74-brute-force-and-enumeration-mitigations)
- [8. Requirements Traceability Matrix](#8-requirements-traceability-matrix)
- [9. Approval](#9-approval)

# 1. Introduction

## 1.1 Purpose

This Interface Control Document (ICD) defines, in complete and unambiguous detail, every external and internal interface exposed and consumed by the Auth Service component of the FreshCart grocery e-commerce web application. It specifies the request and response contracts, data element formats, protocols, error conditions, and security controls governing all authentication and authorization activity in the system, so that client engineers, backend engineers for dependent microservices (Cart Service, Checkout/Order Service), database administrators, and quality assurance engineers can implement, integrate with, and verify the Auth Service without ambiguity. This document is written to be traceable, interface by interface, to the functional requirements (FR-x.x) of the FreshCart Software Requirements Specification (SRS), the architectural and component-level design of the FreshCart Software Design Document (SDD), and the test cases of the FreshCart Software Test Plan (STP).

This ICD does not redefine functional scope established in the SRS or architectural decisions established in the SDD; it elaborates the interface-level detail — payload schemas, headers, status codes, and data formats — that those documents describe at a narrative level but do not fully specify.

## 1.2 Scope

This document covers all interfaces in which the Auth Service is a party, specifically:

- The external client-facing REST interface exposed through the API Gateway, covering registration, email verification, login, token refresh, logout, password reset, profile management, and saved-address management (SRS §3.2.1, FR-1.1 through FR-1.18 and FR-1.22; FR-1.19 through FR-1.21 are owned by the Checkout/Order Service per SDD §2.6).

- The internal data-persistence interface between the Auth Service and its dedicated PostgreSQL schema, running within a Docker container (SRS §3.4, §3.5; SDD §2.3, §3.2).

- The internal JWT issuance and verification interface shared, as a library, with the Cart Service and the Checkout/Order Service (SDD §4.5.2).

- The internal, asynchronous interface between the Auth Service and the Notification Component used to dispatch verification and password-reset email (SDD §4.5.4).

- The internal service-to-service interface through which the Checkout/Order Service retrieves a registered user's saved shipping address, an entity owned by the Auth Service (SDD §3.2, §3.3).

Interfaces owned exclusively by the Product Search Service, Cart Service, or Checkout/Order Service that do not involve the Auth Service are out of scope for this document and are addressed in their own respective ICDs, where applicable. The visual design of the web client is out of scope, consistent with SRS §3.1.1.

## 1.3 Definitions, Acronyms, and Abbreviations

| **Term** | **Definition** |
|----|----|
| ICD | Interface Control Document |
| SRS | FreshCart Software Requirements Specification, Version 1.2 |
| SDD | FreshCart Software Design Document, Version 1.2 |
| STP | FreshCart Software Test Plan, Version 1.1 |
| JWT | JSON Web Token; a compact, URL-safe token format used for authentication and authorization (RFC 7519) |
| Access Token | A short-lived JWT presented as a bearer credential on authenticated requests |
| Refresh Token | A longer-lived JWT (or opaque token) used solely to obtain a new access token without re-authentication |
| Claim | A named piece of information asserted within a JWT payload (e.g., sub, exp) |
| IDOR | Insecure Direct Object Reference — an authorization vulnerability class in which a user accesses a resource they do not own |
| FR | Functional Requirement, as identified in the SRS |
| NFR | Non-Functional Requirement, as identified in the SRS |
| TC | Test Case identifier, as defined in the STP |
| UUID | Universally Unique Identifier |
| TLS | Transport Layer Security |

## 1.4 References

- FreshCart Software Requirements Specification (SRS), Version 1.2, October 11, 2026.

- FreshCart Software Design Document (SDD), Version 1.2, conforming to IEEE Std 1016-2009.

- FreshCart Software Test Plan (STP), Version 1.1, conforming to IEEE Std 829-2008, October 11, 2026.

- IEEE Std 1016-2009, IEEE Standard for Information Technology — Systems Design — Software Design Descriptions.

- RFC 7519, JSON Web Token (JWT), Internet Engineering Task Force.

- RFC 6749, The OAuth 2.0 Authorization Framework (bearer token conventions referenced for header format).

- Express.js Official Documentation, https://expressjs.com/

- PostgreSQL Official Documentation, https://www.postgresql.org/docs/

- Docker Documentation, https://docs.docker.com/

## 1.5 Document Overview

Section 2 provides an overview of the Auth Service's interface context. Section 3 summarizes all interfacing entities and the direction of each interface. Section 4 provides the detailed specification of every external and internal interface, including request/response schemas, headers, and error conditions. Section 5 defines every data element and structure referenced by those interfaces. Section 6 specifies the common error-response format and the complete Auth Service error-code catalog. Section 7 addresses interface-level security controls. Section 8 provides a requirements traceability matrix linking each interface to its governing FR(s) and STP test case(s). Section 9 records document approval.

# 2. Interface Overview

The Auth Service is one of four bounded-context microservices in the FreshCart architecture (SDD §2.1–§2.2), responsible for identity lifecycle management: registration, email verification, authentication, token issuance and revocation, account protection (lockout/throttling), profile management, and saved-address management. It is the sole owner of the Users and Addresses entities defined in SRS §3.4 and SDD §3.2. All other services treat these entities as external data owned by the Auth Service.

The diagram below (textual, per the conventions of this ICD) summarizes the Auth Service's interface context:

```
Web Client
      | HTTPS (TLS 1.2+), JSON, Bearer JWT
      v
API Gateway  ---->  Auth Service  ---->  PostgreSQL ("auth" schema, Docker)
                        |      \
                        |       \--> Notification Component --> Email Delivery Service
                        |
                        |  (shared JWT verification library, no network call)
                        v
         Cart Service  &  Checkout/Order Service
                        ^
                        | internal route (X-Internal-Key + forwarded user token) — saved-address lookup
                        |
         Checkout/Order Service  ---->  Auth Service (address sub-interface)
```

# 3. Interfacing Entities

Table 3-1 summarizes every entity that interfaces with the Auth Service, the nature of the interface, and the section of this document in which it is fully specified.

| **Interfacing Entity** | **Interface Type** | **Direction (relative to Auth Service)** | **Specified In** |
|----|----|----|----|
| Web Client (via API Gateway) | External, synchronous REST/JSON over HTTPS | Inbound | §4.1 |
| PostgreSQL Database ("auth" schema, Docker container) | Internal, synchronous, PostgreSQL wire protocol | Outbound | §4.2 |
| JWT Verification Middleware (shared library, embedded in Cart Service and Checkout/Order Service) | Internal, stateless, in-process (no network call) | Bidirectional (token issued by Auth Service, verified locally by consumers) | §4.3 |
| Notification Component | Internal, asynchronous, fire-and-forget with retry | Outbound | §4.4 |
| Checkout/Order Service | Internal, synchronous REST/JSON over the container network; X-Internal-Key header plus the forwarded user access token (§4.3) | Inbound (address retrieval) | §4.5 |

# 4. Detailed Interface Specifications

## 4.1 External Interface: Client ↔ Auth Service (via API Gateway)

All endpoints in this section are exposed to the client exclusively through the API Gateway, which routes /api/auth/\* to the Auth Service container's /auth/\* (dropping the /api prefix) over the internal network and appends the client's IP address to X-Forwarded-For (SDD §2.3, §4.5.1). In production the Gateway terminates TLS 1.2+; in the integration environment the Gateway listens on http://localhost:8080 and serves HTTPS (TLS 1.2+) only when TLS_CERT_PATH and TLS_KEY_PATH are set, otherwise plain HTTP (development only). In development the service can also be reached directly on its own port (3001) (SDD §2.3). All requests and responses use Content-Type: application/json, per SRS §3.1.4. Authenticated endpoints require a bearer JWT access token in the Authorization header, in the form Authorization: Bearer \<access_token\>.

**Request-body validation (all endpoints in this section).** String fields are trimmed of surrounding whitespace before their length and format checks (passwords and refresh tokens are taken as is). A field that fails validation yields 400 VALIDATION_ERROR with message "One or more fields are invalid." and details of the form {"fields": {"\<fieldName\>": "\<problem\>"}}, listing every failed field at once (for example {"fields": {"email": "must be a valid email address", "password": "must contain a symbol"}}). A body that is not a JSON object (missing, an array, or sent without Content-Type: application/json) yields 400 VALIDATION_ERROR "The request body must be a JSON object." and a body that cannot be parsed as JSON, or exceeds 16 KB, yields 400 VALIDATION_ERROR "The request body could not be parsed as JSON."; both with details {}. AUTH-EXT-02 and AUTH-EXT-07 report an unreadable body or missing token as 400 ONE_TIME_TOKEN_INVALID instead.

### 4.1.1 Base Path and Conventions

| **Attribute**      | **Value**                                  |
|--------------------|--------------------------------------------|
| Base Path          | /auth                                      |
| Protocol           | HTTPS, TLS 1.2 or higher, at the API Gateway (SRS §3.1.4); plain HTTP only in development (see above) |
| Content-Type       | application/json (request and response)    |
| Character Encoding | UTF-8                                      |
| Date/Time Format   | ISO-8601, UTC (e.g., 2026-09-14T18:30:00Z) |
| Identifier Format  | UUID v4, string representation             |
| Error Format       | See §6 (uniform structured error envelope) |

### AUTH-EXT-01 POST /auth/register — Register Account

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Auth Service |
| Authentication Required | No |
| Traces To | FR-1.1, FR-1.2, FR-1.3, FR-1.4, FR-1.5, FR-1.6; STP TC-ACC-001, TC-ACC-002, TC-ACC-003, TC-ACC-004, TC-ACC-005, TC-ACC-006, TC-ACC-007, TC-ACC-008, TC-ACC-009, TC-ACC-010, TC-ACC-011, TC-ACC-012, TC-ACC-013, TC-ACC-014 |

Registers a new guest user as a Registered Customer. The system validates that the email address is syntactically well-formed and not already registered, and enforces the password-complexity policy defined in Table 5-3 before persisting the account in an unverified state.

**Request Headers:**

```
Content-Type: application/json
```

**Request Body (JSON):**

```json
{
  "email": "string, required, well-formed address (local@domain.tld), at most 254 characters",
  "password": "string, required, see password policy (Table 5-3)",
  "displayName": "string, required, 1-100 characters"
}
```

The email is trimmed and lower-cased before it is stored, so uniqueness is case-insensitive.

**Success Response:**

```json
201 Created
{
  "user": {
    "id": "UUID",
    "email": "string",
    "displayName": "string",
    "emailVerified": false,
    "contactPhone": null,
    "createdAt": "ISO-8601 datetime"
  }
}
```

The user object is the full User representation, identical in shape to the AUTH-EXT-08 response.

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | The body is not a JSON object; a required field is missing, empty, or not a string; the email is malformed or longer than 254 characters; the display name is longer than 100 characters; or the password fails the complexity policy (Table 5-3). |
| 409 | EMAIL_ALREADY_EXISTS | The submitted email address is already associated with an existing account. |

**Side Effects / Internal Interactions:** On success, invokes the Notification Component (§4.4) to dispatch an email-verification message containing a time-limited verification token to the supplied address.

### AUTH-EXT-02 POST /auth/verify — Verify Email Address

| **Attribute**           | **Value**                          |
|-------------------------|------------------------------------|
| Direction               | Client → Auth Service              |
| Authentication Required | No                                 |
| Traces To               | FR-1.6; STP TC-ACC-013, TC-ACC-014 |

Confirms a user's email address using the time-limited, single-use verification token issued at registration. Until this endpoint succeeds, the account cannot use its profile: AUTH-EXT-08 and AUTH-EXT-09 return 403 EMAIL_NOT_VERIFIED (FR-1.6). Login is still permitted.

**Request Headers:**

```
Content-Type: application/json
```

**Request Body (JSON):**

```json
{
  "token": "string, required, opaque verification token"
}
```

**Success Response:**

```json
200 OK
{
  "verified": true,
  "userId": "UUID"
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | ONE_TIME_TOKEN_INVALID | The token is missing, longer than 512 characters, malformed, unknown, or does not correspond to a pending verification. |
| 410 | ONE_TIME_TOKEN_EXPIRED | The token has expired or has already been used (single-use enforcement). |

**Side Effects / Internal Interactions:** Sets Users.email_verified = true. No further notification is dispatched.

### AUTH-EXT-03 POST /auth/login — Authenticate (Login)

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Auth Service |
| Authentication Required | No |
| Traces To | FR-1.7, FR-1.8, FR-1.9, FR-1.10, FR-1.11, FR-1.12, FR-1.13, FR-1.14; STP TC-ACC-015, TC-ACC-016, TC-ACC-017, TC-ACC-018, TC-ACC-019, TC-ACC-020, TC-ACC-021, TC-ACC-022, TC-ACC-023 |

Authenticates a Registered Customer by email and password and, on success, issues a signed JWT access token and refresh token (§5.1, §5.2). Consecutive failed attempts are counted per account and per source IP address; the account/source is locked or throttled after three consecutive failures, per STP TC-ACC-022, TC-ACC-023. The failure response is identical whether the email or the password was incorrect (FR-1.13).

**Request Headers:**

```
Content-Type: application/json
```

**Request Body (JSON):**

```json
{
  "email": "string, required, 1-254 characters (not format-checked; trimmed and lower-cased)",
  "password": "string, required, 1-256 characters"
}
```

**Success Response:**

```json
200 OK
{
  "accessToken": "JWT string",
  "refreshToken": "JWT string",
  "tokenType": "Bearer",
  "expiresIn": 900,
  "user": {
    "id": "UUID",
    "email": "string",
    "displayName": "string",
    "emailVerified": true,
    "contactPhone": "string | null",
    "createdAt": "ISO-8601 datetime"
  }
}
```

The user object is the full User representation, identical in shape to the AUTH-EXT-08 response.

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | The request body is missing or is not a JSON object; email or password is missing or not a string; the email is empty (after trimming) or longer than 254 characters; or the password is empty or longer than 256 characters. A validation failure is not counted as a failed login. |
| 401 | INVALID_CREDENTIALS | The email/password combination is invalid. Never distinguishes an unknown email from an incorrect password. |
| 423 | ACCOUNT_LOCKED | Three or more consecutive authentication failures have been recorded for this account or source; retry is throttled for **a configurable cool-down period.** While either lock is active, every login for that account or from that source IP is refused with this code, even with the correct password (§7.4). |

**Side Effects / Internal Interactions:** On success, resets the failed-attempt counter for the account and source IP. On failure, increments both counters.

### AUTH-EXT-04 POST /auth/refresh — Refresh Access Token

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Auth Service |
| Authentication Required | No (refresh token presented in body serves as the credential) |
| Traces To | FR-1.9, FR-1.10, FR-1.11; STP TC-ACC-017, TC-ACC-018, TC-ACC-019 |

Exchanges a valid, non-revoked refresh token for a new access token, without requiring the user to re-enter credentials.

**Request Headers:**

```
Content-Type: application/json
```

**Request Body (JSON):**

```json
{
  "refreshToken": "JWT string, required"
}
```

**Success Response:**

```json
200 OK
{
  "accessToken": "JWT string",
  "tokenType": "Bearer",
  "expiresIn": 900
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | The request body is missing or is not a JSON object, or refreshToken is missing or not a string. |
| 401 | TOKEN_INVALID | The refresh token is malformed, has an invalid signature, or has been revoked (e.g., by logout). |
| 401 | TOKEN_EXPIRED | The refresh token's exp claim has passed. |

**Side Effects / Internal Interactions:** None; the presented refresh token remains valid for subsequent refreshes until it expires or is revoked.

### AUTH-EXT-05 POST /auth/logout — Logout

| **Attribute**           | **Value**                 |
|-------------------------|---------------------------|
| Direction               | Client → Auth Service     |
| Authentication Required | Yes (bearer access token) |
| Traces To               | FR-1.22; STP TC-ACC-034   |

Invalidates the current session's refresh token so that it can no longer be used at AUTH-EXT-04. The presented access token remains valid until its own natural expiration, consistent with JWT statelessness; clients are expected to discard it locally.

**Request Headers:**

```
Content-Type: application/json
Authorization: Bearer <accessToken>
```

**Request Body (JSON):**

```json
{
  "refreshToken": "JWT string, required"
}
```

**Success Response:**

```
204 No Content
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | The request body is missing or is not a JSON object, or refreshToken is missing or not a string. |
| 401 | UNAUTHORIZED | No access token is presented (Authorization header missing or not a Bearer credential). |
| 401 | TOKEN_INVALID | The access token is malformed, has an invalid signature, or is not an access token (token_type ≠ "access"); or the refresh token is malformed, has an invalid signature, has been revoked, or does not belong to the authenticated user. An expired but otherwise valid refresh token is accepted and revoked. |
| 401 | TOKEN_EXPIRED | The access token's exp claim has passed. |

**Side Effects / Internal Interactions:** Marks the refresh token's jti as revoked in the Auth Service database (§4.2).

### AUTH-EXT-06 POST /auth/password-reset/request — Request Password Reset

| **Attribute**           | **Value**               |
|-------------------------|-------------------------|
| Direction               | Client → Auth Service   |
| Authentication Required | No                      |
| Traces To               | FR-1.17; STP TC-ACC-028 |

Requests a password-reset email containing a time-limited, single-use reset token. To remain consistent with the non-disclosure principle established for FR-1.13, the response is identical regardless of whether the submitted email address corresponds to a registered account, preventing account enumeration.

**Request Headers:**

```
Content-Type: application/json
```

**Request Body (JSON):**

```json
{
  "email": "string, required, well-formed address, at most 254 characters"
}
```

**Success Response:**

```json
202 Accepted
{
  "message": "If an account with that email exists, a reset link has been sent."
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | The body is not a JSON object, or the email is missing, empty, not a string, syntactically malformed, or longer than 254 characters. |

**Side Effects / Internal Interactions:** If the account exists, invokes the Notification Component (§4.4) to dispatch a password-reset email.

### AUTH-EXT-07 POST /auth/password-reset/confirm — Confirm Password Reset

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Auth Service |
| Authentication Required | No (reset token presented in body serves as the credential) |
| Traces To | FR-1.4, FR-1.18; STP TC-ACC-005, TC-ACC-006, TC-ACC-007, TC-ACC-008, TC-ACC-009, TC-ACC-010, TC-ACC-011, TC-ACC-029, TC-ACC-030 |

Sets a new password using a previously issued reset token. The token is rejected if it has expired or has already been used.

**Request Headers:**

```
Content-Type: application/json
```

**Request Body (JSON):**

```json
{
  "token": "string, required",
  "newPassword": "string, required, see password policy (Table 5-3)"
}
```

**Success Response:**

```json
200 OK
{
  "success": true
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | ONE_TIME_TOKEN_INVALID | The token is missing, longer than 512 characters, malformed, or unknown (an unreadable or non-object body counts as a missing token). |
| 410 | ONE_TIME_TOKEN_EXPIRED | The token has expired or has already been used. |
| 400 | VALIDATION_ERROR | newPassword is missing, empty, not a string, or longer than 256 characters, or it fails the complexity policy (Table 5-3); details.fields.newPassword lists every rule broken. A policy failure leaves the token unused. |

Checks are applied in this order: token shape (400 ONE_TIME_TOKEN_INVALID), newPassword present (400 VALIDATION_ERROR), token lookup (400 ONE_TIME_TOKEN_INVALID / 410 ONE_TIME_TOKEN_EXPIRED), then the complexity policy (400 VALIDATION_ERROR).

**Side Effects / Internal Interactions:** Updates Users.password_hash and revokes all outstanding refresh tokens for the account, forcing re-authentication on all devices.

### AUTH-EXT-08 GET /auth/profile — Retrieve Profile

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Auth Service |
| Authentication Required | Yes (bearer access token) |
| Traces To | FR-1.6, FR-1.15; STP TC-ACC-013, TC-ACC-024, TC-ACC-025 |

Returns the authenticated user's profile information. A user may only retrieve their own profile; the JWT Verification Middleware (§4.3) enforces this by comparing the token's sub claim to the requested resource's owning user_id.

**Request Headers:**

```
Authorization: Bearer <accessToken>
```

**Success Response:**

```json
200 OK
{
  "id": "UUID",
  "email": "string",
  "displayName": "string",
  "emailVerified": true,
  "contactPhone": "string | null",
  "createdAt": "ISO-8601 datetime"
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 401 | UNAUTHORIZED | No access token is presented (Authorization header missing or not a Bearer credential), or the token's account no longer exists (§6). |
| 401 | TOKEN_INVALID | The access token is malformed, has an invalid signature, or is not an access token (token_type ≠ "access"). |
| 401 | TOKEN_EXPIRED | The access token's exp claim has passed. |
| 403 | EMAIL_NOT_VERIFIED | The account's email address has not yet been verified through AUTH-EXT-02 (FR-1.6). The Auth Service checks users.email_verified at request time, so a token issued before verification does not need to be refreshed. |

### AUTH-EXT-09 PUT /auth/profile — Update Profile

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Auth Service |
| Authentication Required | Yes (bearer access token) |
| Traces To | FR-1.6, FR-1.15; STP TC-ACC-013, TC-ACC-024, TC-ACC-025 |

Updates the authenticated user's display name and contact details. Email address changes are out of scope for this endpoint and would require a re-verification workflow not defined in the current SRS baseline.

**Request Headers:**

```
Content-Type: application/json
Authorization: Bearer <accessToken>
```

**Request Body (JSON):**

```json
{
  "displayName": "string, optional, 1-100 characters",
  "contactPhone": "string | null, optional; null clears it"
}
```

A field that is omitted is left unchanged. contactPhone, after trimming, must be at most 32 characters and match `^\+?[0-9][0-9 ()\-.]{2,31}$` (an optional leading "+", then a digit, then at least two more digits, spaces, parentheses, hyphens, or periods); it is stored as sent (trimmed), not normalized. displayName may not be null.

**Success Response:**

```json
200 OK
{
  "id": "UUID",
  "email": "string",
  "displayName": "string",
  "emailVerified": true,
  "contactPhone": "string | null",
  "createdAt": "ISO-8601 datetime"
}
```

Returns the full updated profile, in the same shape as AUTH-EXT-08.

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | The body is not a JSON object, or a supplied field fails validation (displayName empty, longer than 100 characters, or null; contactPhone empty, longer than 32 characters, or not matching the phone format). Checked after the 401/403 conditions. |
| 401 | UNAUTHORIZED | No access token is presented (Authorization header missing or not a Bearer credential), or the token's account no longer exists (§6). |
| 401 | TOKEN_INVALID | The access token is malformed, has an invalid signature, or is not an access token (token_type ≠ "access"). |
| 401 | TOKEN_EXPIRED | The access token's exp claim has passed. |
| 403 | EMAIL_NOT_VERIFIED | The account's email address has not yet been verified through AUTH-EXT-02 (FR-1.6). The Auth Service checks users.email_verified at request time, so a token issued before verification does not need to be refreshed. |

### AUTH-EXT-10 GET /auth/addresses — List Saved Addresses

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Auth Service |
| Authentication Required | Yes (bearer access token) |
| Traces To | FR-1.16, FR-4.4 (saved-address selection at checkout); STP TC-ACC-026, TC-ACC-027, TC-CHK-006 |

Returns all shipping addresses saved to the authenticated user's profile, for use both in profile management and as the saved-address source consumed by the Checkout/Order Service during checkout (§4.5). The default address (if any) comes first, then the others oldest first; a user with no saved addresses gets an empty array. Email verification is not required.

**Request Headers:**

```
Authorization: Bearer <accessToken>
```

**Success Response:**

```json
200 OK
{
  "addresses": [
    {
      "id": "UUID",
      "line1": "string",
      "line2": "string | null",
      "city": "string",
      "region": "string",
      "postalCode": "string",
      "country": "string",
      "isDefault": true
    }
  ]
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 401 | UNAUTHORIZED | No access token is presented (Authorization header missing or not a Bearer credential). |
| 401 | TOKEN_INVALID | The access token is malformed, has an invalid signature, or is not an access token (token_type ≠ "access"). |
| 401 | TOKEN_EXPIRED | The access token's exp claim has passed. |

### AUTH-EXT-11 POST /auth/addresses — Add Saved Address

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Auth Service |
| Authentication Required | Yes (bearer access token) |
| Traces To | FR-1.16, FR-4.3, FR-4.4; STP TC-ACC-026, TC-ACC-027, TC-CHK-005, TC-CHK-006 |

Creates a new saved shipping address for the authenticated user. All required address fields must be present and well-formed (FR-4.3).

**Request Headers:**

```
Content-Type: application/json
Authorization: Bearer <accessToken>
```

**Request Body (JSON):**

```json
{
  "line1": "string, required, 1-200 characters",
  "line2": "string | null, optional, at most 200 characters (\"\" is stored as null)",
  "city": "string, required, 1-100 characters",
  "region": "string, required, 1-100 characters",
  "postalCode": "string, required, at most 20 characters, format per country (Table 5-5)",
  "country": "string, required, ISO 3166-1 alpha-2, case-insensitive (stored upper-case)",
  "isDefault": "boolean, optional, default false"
}
```

Field rules are those of Table 5-5. Making an address the default clears the default flag on the user's other addresses in the same statement.

**Success Response:**

```json
201 Created
{
  "id": "UUID",
  "line1": "string",
  "line2": "string | null",
  "city": "string",
  "region": "string",
  "postalCode": "string",
  "country": "string",
  "isDefault": false
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | The body is not a JSON object, or a required address field is missing, null, empty, or too long, the country is not an assigned ISO 3166-1 alpha-2 code, the postal code does not match the country's format, or isDefault is not a boolean (Table 5-5). |
| 401 | UNAUTHORIZED | No access token is presented (Authorization header missing or not a Bearer credential). |
| 401 | TOKEN_INVALID | The access token is malformed, has an invalid signature, or is not an access token (token_type ≠ "access"). |
| 401 | TOKEN_EXPIRED | The access token's exp claim has passed. |

### AUTH-EXT-12 PUT /auth/addresses/{addressId} — Update Saved Address

| **Attribute**           | **Value**                                       |
|-------------------------|-------------------------------------------------|
| Direction               | Client → Auth Service                           |
| Authentication Required | Yes (bearer access token)                       |
| Traces To               | FR-1.16; STP TC-ACC-026, TC-ACC-027, TC-SEC-006 |

Updates an existing saved address. The Auth Service verifies that {addressId} exists and belongs to the authenticated user before applying the update; if either check fails it returns 403 FORBIDDEN, per the IDOR control in §7.2.

**Request Headers:**

```
Content-Type: application/json
Authorization: Bearer <accessToken>
```

**Request Body (JSON):**

```json
{
  "line1": "string, optional",
  "line2": "string | null, optional; null or \"\" clears it",
  "city": "string, optional",
  "region": "string, optional",
  "postalCode": "string, optional",
  "country": "string, optional, ISO 3166-1 alpha-2, case-insensitive",
  "isDefault": "boolean, optional"
}
```

Only the fields supplied are changed; each follows the same rules as in AUTH-EXT-11 (Table 5-5), and only line2 may be null. When country or postalCode is supplied, the postal code is validated against the resulting country (the supplied value, or the stored one if omitted). The ownership check (403) is applied before the body is validated (400).

**Success Response:**

```
200 OK — returns the updated address object, in the same shape as AUTH-EXT-11.
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | The body is not a JSON object, or a supplied field is malformed (as for AUTH-EXT-11; a field other than line2 is null; or the postal code does not match the resulting country's format). |
| 401 | UNAUTHORIZED | No access token is presented (Authorization header missing or not a Bearer credential). |
| 401 | TOKEN_INVALID | The access token is malformed, has an invalid signature, or is not an access token (token_type ≠ "access"). |
| 401 | TOKEN_EXPIRED | The access token's exp claim has passed. |
| 403 | FORBIDDEN | No address with the given identifier is owned by the authenticated user. Returned uniformly whether the identifier is malformed (not a UUID), the address does not exist, or it belongs to another user, so the response never discloses whether the address exists (§7.2). |

### AUTH-EXT-13 DELETE /auth/addresses/{addressId} — Delete Saved Address

| **Attribute**           | **Value**                                       |
|-------------------------|-------------------------------------------------|
| Direction               | Client → Auth Service                           |
| Authentication Required | Yes (bearer access token)                       |
| Traces To               | FR-1.16; STP TC-ACC-026, TC-ACC-027, TC-SEC-006 |

Deletes a saved address owned by the authenticated user. The same ownership check described in AUTH-EXT-12 applies.

**Request Headers:**

```
Authorization: Bearer <accessToken>
```

**Success Response:**

```
204 No Content
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 401 | UNAUTHORIZED | No access token is presented (Authorization header missing or not a Bearer credential). |
| 401 | TOKEN_INVALID | The access token is malformed, has an invalid signature, or is not an access token (token_type ≠ "access"). |
| 401 | TOKEN_EXPIRED | The access token's exp claim has passed. |
| 403 | FORBIDDEN | No address with the given identifier is owned by the authenticated user. Returned uniformly whether the identifier is malformed (not a UUID), the address does not exist, or it belongs to another user, so the response never discloses whether the address exists (§7.2). |

## 4.2 Internal Interface: Auth Service ↔ PostgreSQL Database

The Auth Service owns a dedicated "auth" schema within the shared, Dockerized PostgreSQL instance (SRS §3.4, §3.5; SDD §2.1, §2.3). Other services use Auth data only through the interfaces of §4.1 and §4.5; no other service currently reads or writes this schema directly (SDD §3.3). The connection is made over TCP using a standard PostgreSQL client library (e.g., node-postgres / pg), with the connection string supplied via the AUTH_DB_URL environment variable, never hard-coded (SRS §3.5). The "auth" schema and its tables are created and evolved only by the Auth Service's own versioned up/down migrations; the database initialization script (.devcontainer/initdb.sql) performs only extension and database-level setup (SDD §2.3).

| **Table** | **Key Columns** | **Purpose / Notes** |
|----|----|----|
| users | id (PK, UUID), email (unique), password_hash, display_name, email_verified, contact_phone, created_at | Primary identity record. password_hash is a salted cryptographic hash (§7.1); plaintext passwords are never persisted. |
| addresses | id (PK, UUID), user_id (FK → users.id), line1, line2, city, region, postal_code, country, is_default | Saved shipping addresses only (FR-1.16); written exclusively by the Auth Service. Retrieved internally by the Checkout/Order Service via §4.5. Order shipping-address snapshots are stored by the Checkout/Order Service in its own order_shipping_addresses table (Checkout/Order Service ICD §5.2), never in this table. |
| email_verification_tokens | token (PK; SHA-256 hash of the issued token, never the raw token), user_id (FK), expires_at, used_at (nullable) | Backs AUTH-EXT-01 / AUTH-EXT-02. A non-null used_at causes subsequent verification attempts to return ONE_TIME_TOKEN_EXPIRED. |
| password_reset_tokens | token (PK; SHA-256 hash of the issued token, never the raw token), user_id (FK), expires_at, used_at (nullable) | Backs AUTH-EXT-06 / AUTH-EXT-07, enforcing single-use, time-limited reset tokens (FR-1.17, FR-1.18). |
| refresh_tokens | jti (PK), user_id (FK), issued_at, expires_at, revoked_at (nullable) | Backs AUTH-EXT-04 / AUTH-EXT-05. Logout sets revoked_at; AUTH-EXT-04 rejects any token whose jti is revoked or expired. |
| auth_failure_counters | account_key (PK), source_ip, failure_count, locked_until (nullable) | Backs the lockout/throttling behavior of AUTH-EXT-03 (FR-1.14), keyed by both account and source IP per the dual-mitigation design (SDD §4.1). Each failed login updates two rows: one with account_key = "account:\<normalized email\>" (the submitted email, trimmed and lower-cased, whether or not it is registered, so lockouts disclose nothing about which emails exist) and one with account_key = "ip:\<source ip\>". source_ip records the last source IP seen for the row. A login is refused with ACCOUNT_LOCKED while either row has locked_until in the future; a successful login deletes both rows. |

Database transactions guarantee that a password reset (password update plus refresh-token revocation) and a login-failure recording (counter increment plus lockout evaluation) each occur atomically, consistent with SRS §3.4 and §3.6.1.

## 4.3 Internal Interface: JWT Issuance and Verification

The Auth Service is the sole issuer of access and refresh tokens. Verification, however, is performed locally and statelessly by every service that requires an authenticated context (Auth Service itself, Cart Service, Checkout/Order Service) through a shared JWT Verification Middleware library (SDD §4.5.2); this is an in-process interface, not a network call, so that no service is required to call back to the Auth Service to validate a token on every request.

| **Attribute** | **Value** |
|----|----|
| Signing Algorithm | RS256 (asymmetric) — the Auth Service holds the private signing key; the public verification key is distributed to all consuming services via the JWT_PUBLIC_KEY environment variable. |
| Access Token Lifetime | 900 seconds (15 minutes), configurable via environment variable |
| Refresh Token Lifetime | 604,800 seconds (7 days), configurable via environment variable |
| Claims | See Table 5-1 and Table 5-2 |
| Verification Steps (performed by every consumer) | 1\) Verify the RS256 signature against JWT_PUBLIC_KEY (no other algorithm is accepted) and that iss is "freshcart-auth-service". 2) Verify exp is present and has not passed. 3) Verify token_type matches the expected value (access vs. refresh) for the endpoint; an access token must also carry sub (a UUID), email, and email_verified (Table 5-1). 4) For resource-scoped requests, compare the sub claim to the resource's owning user_id (IDOR control, §7.2). |

A failed verification step is reported by the Auth Service as 401 TOKEN_INVALID (bad signature, malformed token, or wrong token_type) or 401 TOKEN_EXPIRED (exp passed), and a missing access token as 401 UNAUTHORIZED (Table 6-1). The Cart and Checkout/Order Services report every missing, invalid, or expired access token as 401 UNAUTHORIZED. This rule is defined once in SDD §5.4.

Internal (service-to-service) routes do not use a separate service token. Every internal call sends the shared secret in the X-Internal-Key header, matching the INTERNAL_API_KEY environment variable supplied to every service; the receiving service rejects a missing or wrong key with 401 UNAUTHORIZED. The customer's own credential (Authorization bearer token and/or X-Cart-Session-Token) is forwarded only where the receiving service resolves or enforces ownership: AUTH-INT-01 (§4.5; X-Internal-Key plus the forwarded bearer token, path /internal/auth/addresses/{addressId}) and CART-INT-01 (Cart Service ICD). PCAT-INT-01 and CHK-INT-01 are key-only. For AUTH-INT-01 the Auth Service verifies the forwarded access token with the steps above and applies its ownership check to the token's sub claim. The API Gateway never routes /internal/\* paths (SDD §4.5.2).

## 4.4 Internal Interface: Auth Service ↔ Notification Component

The Notification Component is a shared, asynchronous dispatcher (SDD §4.5.4) invoked by the Auth Service to send transactional email through the external Email Delivery Service (SRS §3.1.3). The call is fire-and-forget with retry, so that an outage of the email provider does not block or fail the invoking Auth Service request (NFR §3.6.1).

**Internal Call Contract:** Notification.send(payload)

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

| **Trigger** | **Template** | **Invoking Endpoint** | **Traces To** |
|----|----|----|----|
| Successful registration | EMAIL_VERIFICATION | AUTH-EXT-01 (POST /auth/register) | FR-1.5 |
| Password-reset request for a registered email | PASSWORD_RESET | AUTH-EXT-06 (POST /auth/password-reset/request) | FR-1.17 |

This interface does not return a synchronous success/failure result to the calling endpoint; delivery failures are logged and retried by the Notification Component and do not surface as an Auth Service error response, consistent with the graceful-degradation requirement of NFR §3.6.1.

## 4.5 Internal Interface: Checkout/Order Service ↔ Auth Service (Saved-Address Retrieval)

The domain model in SDD §3.1 shows an order's shipping address copied from a saved Address, and the SDD Data Dictionary (§3.2) assigns ownership of the Address entity to the Auth Service. Because the Checkout/Order Service must resolve a previously saved address selected during checkout (FR-4.4), it invokes the following internal, service-to-service endpoint on the Auth Service rather than accessing the "auth" schema directly, following the internal-route convention of SDD §3.3.

### AUTH-INT-01 GET /internal/auth/addresses/{addressId} — Retrieve Saved Address (Service-to-Service)

| **Attribute** | **Value** |
|----|----|
| Direction | Checkout/Order Service → Auth Service |
| Authentication Required | Yes (X-Internal-Key header, plus the customer's access token forwarded from the originating client request; see §4.3) |
| Traces To | FR-4.2, FR-4.4 (saved-address selection at checkout); STP TC-CHK-004, TC-CHK-006 |

Not exposed through the API Gateway; reachable only over the internal container network. Returns the same address fields as AUTH-EXT-10/11 (without isDefault), allowing the Checkout/Order Service to copy the address fields into its own order_shipping_addresses snapshot (Checkout/Order Service ICD §5.2) without reading or writing the Auth Service's addresses table (SDD §3.3).

**Request Headers:**

```
X-Internal-Key: <INTERNAL_API_KEY>
Authorization: Bearer <accessToken>   (the customer's token, forwarded)
```

**Success Response:**

```json
200 OK
{
  "id": "UUID",
  "line1": "string",
  "line2": "string | null",
  "city": "string",
  "region": "string",
  "postalCode": "string",
  "country": "string"
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 401 | UNAUTHORIZED | The X-Internal-Key header is missing or wrong (checked first; message "A valid X-Internal-Key header is required."), or no access token is forwarded (Authorization header missing or not a Bearer credential). |
| 401 | TOKEN_INVALID | The forwarded access token is malformed, has an invalid signature, or is not an access token (token_type ≠ "access"). |
| 401 | TOKEN_EXPIRED | The forwarded access token's exp claim has passed. |
| 403 | FORBIDDEN | No address with the given identifier is owned by the user identified by the forwarded access token's sub claim. Returned uniformly whether the identifier is malformed (not a UUID), the address does not exist, or it belongs to another user, so the response never discloses whether the address exists (§7.2). |

# 5. Data Element Definitions

## 5.1 Access Token Claims (Table 5-1)

| **Claim** | **Type** | **Description** |
|----|----|----|
| sub | string (UUID) | Subject — the authenticated user's id. |
| email | string | The user's email address at time of issuance. |
| email_verified | boolean | Mirrors Users.email_verified at time of issuance. |
| token_type | string | Fixed value "access", used by verifiers to reject a refresh token presented as an access token. |
| iat | integer (Unix epoch seconds) | Issued-at time. |
| exp | integer (Unix epoch seconds) | Expiration time; 15 minutes after iat by default. |
| jti | string | Unique token identifier, used for auditability. |
| iss | string | Fixed value "freshcart-auth-service". |

## 5.2 Refresh Token Claims (Table 5-2)

| **Claim** | **Type** | **Description** |
|----|----|----|
| sub | string (UUID) | Subject — the authenticated user's id. |
| token_type | string | Fixed value "refresh". |
| iat | integer (Unix epoch seconds) | Issued-at time. |
| exp | integer (Unix epoch seconds) | Expiration time; 7 days after iat by default. |
| jti | string | Unique token identifier, persisted in refresh_tokens (§4.2) to support revocation on logout. |
| iss | string | Fixed value "freshcart-auth-service". |

## 5.3 Password Complexity Policy (Table 5-3)

Applied at AUTH-EXT-01 (registration) and AUTH-EXT-07 (password-reset confirmation), per FR-1.4 and STP TC-ACC-005, TC-ACC-006, TC-ACC-007, TC-ACC-008, TC-ACC-009, TC-ACC-010, TC-ACC-011:

- Minimum length: 8 characters.

- Maximum length: 72 bytes, measured as UTF-8 (the bcrypt input limit); a longer password is rejected with 400 VALIDATION_ERROR rather than silently truncated.

- Must contain at least one uppercase letter, one lowercase letter, one numeral, and one symbol.

- Must not contain the user's email address (local part) or display name as a substring, case-insensitive.

## 5.4 User Entity (Table 5-4)

| **Field** | **Type** | **Constraints / Notes** |
|----|----|----|
| id | UUID | Primary key. |
| email | string | Unique; well-formed (local@domain.tld), at most 254 characters; stored trimmed and lower-cased, so uniqueness and login are case-insensitive; used as the login identifier. |
| password_hash | string | Salted cryptographic hash only; plaintext is never stored or logged. |
| display_name | string | 1–100 characters (after trimming). |
| email_verified | boolean | False until AUTH-EXT-02 succeeds. |
| contact_phone | string, nullable | Optional profile field (API field contactPhone, null when unset). When set: at most 32 characters, matching `^\+?[0-9][0-9 ()\-.]{2,31}$` (AUTH-EXT-09); stored as sent (trimmed). |
| created_at | datetime (ISO-8601, UTC) | Set at registration; immutable. |

## 5.5 Address Entity (Table 5-5)

| **Field** | **Type** | **Constraints / Notes** |
|----|----|----|
| id | UUID | Primary key. |
| user_id | UUID (FK) | References users.id; NOT NULL. Every row is a saved address belonging to a registered user. Shipping-address snapshots for orders, including guest orders, are owned by the Checkout/Order Service (order_shipping_addresses, Checkout/Order Service ICD §5.2) and are never written to this table. |
| line1 | string | Required; 1–200 characters. |
| line2 | string, nullable | Optional; at most 200 characters; null when absent (an empty string is stored as null). The API field line2 is always present and null when unset. |
| city | string | Required; 1–100 characters. |
| region | string | Required (state/province); 1–100 characters. |
| postal_code | string | Required; at most 20 characters; format validated per destination country: US `^\d{5}(-\d{4})?$` (ZIP or ZIP+4); CA `A1A 1A1` (space optional, case-insensitive); GB outward + inward code (e.g. `SW1A 1AA`, space optional, case-insensitive); every other country `^[A-Za-z0-9 -]{3,10}$`. Stored as sent (trimmed). |
| country | string | Required; an assigned ISO 3166-1 alpha-2 code. Accepted in either case (e.g. "us") and stored upper-case ("US"). |
| is_default | boolean | Indicates the address pre-selected during checkout when a user has more than one saved address. |

# 6. Common Error Response Format and Error Code Catalog

Per SDD §5.4 and NFR §3.6.1, every Auth Service interface returns errors using the following structured envelope. Internal implementation details (stack traces, raw database error text) are never included in the details object.

```json
{
  "error": {
    "code": "STRING_ERROR_CODE",
    "message": "Human-readable description",
    "details": {}
  }
}
```

details is always present and is {} unless stated otherwise. For a field-level VALIDATION_ERROR it has exactly one form, {"fields": {"\<fieldName\>": "\<problem\>"}}, naming every failed field (§4.1):

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "One or more fields are invalid.",
    "details": { "fields": { "postalCode": "is not a valid postal code for country US" } }
  }
}
```

## 6.1 Error Code Catalog (Table 6-1)

| **HTTP Status** | **Error Code** | **Meaning** |
|----|----|----|
| 400 | VALIDATION_ERROR | One or more request fields failed format or business-rule validation. |
| 400 | ONE_TIME_TOKEN_INVALID | A single-use email-verification or password-reset token is malformed or unknown. |
| 401 | UNAUTHORIZED | No bearer access token was presented, the access token's account no longer exists (AUTH-EXT-08/09, see below), or an internal request (AUTH-INT-01) lacked a valid X-Internal-Key header. |
| 401 | INVALID_CREDENTIALS | Login failed; deliberately does not indicate which of email/password was wrong. |
| 401 | TOKEN_INVALID | An access or refresh JWT failed signature or structural validation, carries the wrong token_type, has been revoked, or does not belong to the authenticated user. |
| 401 | TOKEN_EXPIRED | An access or refresh JWT has passed its expiration time. |
| 403 | FORBIDDEN | The requested resource identifier is malformed, does not exist, or is not owned by the authenticated subject (IDOR control). Returned uniformly in both cases; the Auth Service does not return 404 for owner-scoped resources (§7.2, SDD §5.4). |
| 403 | EMAIL_NOT_VERIFIED | The account's email address has not been verified; the profile endpoints are unavailable until AUTH-EXT-02 succeeds (FR-1.6). |
| 409 | EMAIL_ALREADY_EXISTS | Registration was attempted with an email already on file. |
| 410 | ONE_TIME_TOKEN_EXPIRED | A single-use email-verification or password-reset token has expired or has already been used. |
| 423 | ACCOUNT_LOCKED | The account or source IP is temporarily locked after repeated authentication failures. |
| 429 | RATE_LIMITED | The client's source IP has exceeded its request budget (API Gateway control: one fixed-window budget per source IP shared across all routed public endpoints of all services, not per endpoint; the response carries Retry-After). Applicable to every public Auth Service endpoint routed through the Gateway; never returned by internal endpoints. |
| 500 | INTERNAL_ERROR | An unexpected server-side failure occurred; no implementation detail is disclosed. |
| 503 | SERVICE_UNAVAILABLE | The database is temporarily unreachable; the request made no change and may be retried (STP TC-INT-006). |

Each error code in Table 6-1 maps to exactly one HTTP status. JWT failures (access and refresh tokens) use TOKEN_INVALID / TOKEN_EXPIRED with 401; single-use email tokens (verification and password reset) use ONE_TIME_TOKEN_INVALID with 400 and ONE_TIME_TOKEN_EXPIRED with 410. On bearer-authenticated endpoints a missing access token yields UNAUTHORIZED, a malformed, wrongly signed, or wrong-type access token TOKEN_INVALID, and an expired access token TOKEN_EXPIRED; non-Auth services instead return UNAUTHORIZED for every access-token failure (SDD §5.4).

In addition to the conditions listed in each endpoint's error table, 500 INTERNAL_ERROR and 503 SERVICE_UNAVAILABLE (database unreachable; no change was made and the request may be retried) apply to every endpoint in §4.1 and §4.5, and 429 RATE_LIMITED applies to every public endpoint routed through the API Gateway (§4.1). The Gateway's rate limit is one budget per source IP across all routed public endpoints (RATE_LIMIT_MAX requests, default 100, per RATE_LIMIT_WINDOW_MS, default 60,000 ms); a 429 carries Retry-After (seconds), and every routed response carries RateLimit-Limit, RateLimit-Remaining, and RateLimit-Reset (SDD §4.5.1).

**Access token for an account that no longer exists.** No interface deletes accounts, but if an account is removed from the database (its addresses and tokens are deleted with it), a still-unexpired access token issued to it is handled as follows: AUTH-EXT-08 and AUTH-EXT-09 return 401 UNAUTHORIZED ("A valid bearer access token is required."); AUTH-EXT-10 returns 200 with an empty addresses array; AUTH-EXT-12, AUTH-EXT-13, and AUTH-INT-01 return the uniform 403 FORBIDDEN (no address is owned by that subject); AUTH-EXT-05 returns 401 TOKEN_INVALID (the refresh token no longer exists), as does AUTH-EXT-04 for the account's refresh token. AUTH-EXT-11 returns 401 UNAUTHORIZED (no address is created).

# 7. Security Considerations

## 7.1 Transport and Credential Security

- The client-facing interfaces in §4.1 require HTTPS with TLS 1.2 or higher, terminated at the API Gateway; with TLS configured, connections offering an older protocol are rejected there (SRS §3.6.3, STP TC-SEC-003). The Gateway enables TLS when TLS_CERT_PATH and TLS_KEY_PATH are set (npm run certs:generate creates a self-signed development certificate); without them it serves plain HTTP, which is for development only. The internal interface in §4.5 uses plain HTTP on the internal container network (SDD §5.3).

- Passwords are never transmitted in a response body, logged, or stored other than as a salted cryptographic hash (SRS §3.6.3, STP TC-SEC-002).

- JWTs are signed with an asymmetric key pair held exclusively by the Auth Service; consuming services hold only the public verification key (SRS §3.6.3, STP TC-INT-005, TC-SEC-001).

- No full payment card data passes through, or is stored by, the Auth Service; this interface has no involvement in payment handling (SRS §3.6.3, STP TC-SEC-004).

## 7.2 Authorization and IDOR Controls

Every resource-scoped endpoint in §4.1 (profile and address endpoints) and the internal endpoint in §4.5 enforces resource ownership by comparing the JWT's sub claim to the owning user_id of the requested resource, before any data is returned or modified. A request for a resource that does not exist, or that is owned by a different user, returns the same 403 FORBIDDEN response, so the response never discloses whether the resource exists (SDD §5.4), satisfying SRS §3.6.3 and STP TC-SEC-006 and TC-SEC-007.

## 7.3 Input Validation and Injection Mitigation

All request bodies are validated server-side against the schemas in §4.1 before use in any database query; parameterized queries are used exclusively for all "auth" schema access (§4.2), mitigating SQL injection per SRS §3.6.3 and STP TC-SEC-005.

## 7.4 Brute-Force and Enumeration Mitigations

- AUTH-EXT-03 (login) locks further attempts after three consecutive failures, tracked per account and per source IP (FR-1.14, STP TC-ACC-022, TC-ACC-023). The threshold and cool-down are configurable (MAX_LOGIN_FAILURES, default 3; LOCKOUT_SECONDS, default 900).

- Source IP for the per-IP lockout: the Auth Service takes the client IP from X-Forwarded-For only when the TRUST_PROXY environment variable is set; it is passed to Express's "trust proxy" setting ("true" trusts every hop, any other non-empty value such as "uniquelocal", an address/subnet list, or a hop count is used as given). The default (unset, empty, or "false") ignores X-Forwarded-For and uses the TCP peer address, so a client cannot spoof its source IP. Behind the API Gateway, which appends the client's IP to X-Forwarded-For, the Docker Compose and Kubernetes configurations set TRUST_PROXY=uniquelocal so that the Gateway's forwarded client IP is used rather than the Gateway's own address. Caveat: "uniquelocal" trusts every private-network (RFC 1918 / unique-local) hop, so any client on that private network that can reach the Auth Service directly can spoof X-Forwarded-For; production deployments should set TRUST_PROXY to the Gateway's address or hop count instead.

- AUTH-EXT-03 never discloses whether the email or password was the incorrect field (FR-1.13, STP TC-ACC-021).

- AUTH-EXT-06 (password-reset request) returns an identical response whether or not the submitted email is registered, preventing account enumeration.

# 8. Requirements Traceability Matrix

This matrix maps every interface defined in Section 4 to its governing SRS functional requirement(s) and the corresponding STP test case(s), to be maintained as a living artifact through implementation and test execution.

| **Interface ID** | **Endpoint / Component** | **Traces to FR(s)** | **STP Test Case ID(s)** |
|----|----|----|----|
| AUTH-EXT-01 | POST /auth/register | FR-1.1 through FR-1.6 | TC-ACC-001, TC-ACC-002, TC-ACC-003, TC-ACC-004, TC-ACC-005, TC-ACC-006, TC-ACC-007, TC-ACC-008, TC-ACC-009, TC-ACC-010, TC-ACC-011, TC-ACC-012, TC-ACC-013, TC-ACC-014 |
| AUTH-EXT-02 | POST /auth/verify | FR-1.6 | TC-ACC-013, TC-ACC-014 |
| AUTH-EXT-03 | POST /auth/login | FR-1.7 through FR-1.14 | TC-ACC-015, TC-ACC-016, TC-ACC-017, TC-ACC-018, TC-ACC-019, TC-ACC-020, TC-ACC-021, TC-ACC-022, TC-ACC-023 |
| AUTH-EXT-04 | POST /auth/refresh | FR-1.9, FR-1.10, FR-1.11 | TC-ACC-017, TC-ACC-018, TC-ACC-019 |
| AUTH-EXT-05 | POST /auth/logout | FR-1.22 | TC-ACC-034 |
| AUTH-EXT-06 | POST /auth/password-reset/request | FR-1.17 | TC-ACC-028 |
| AUTH-EXT-07 | POST /auth/password-reset/confirm | FR-1.4, FR-1.18 | TC-ACC-005, TC-ACC-006, TC-ACC-007, TC-ACC-008, TC-ACC-009, TC-ACC-010, TC-ACC-011, TC-ACC-029, TC-ACC-030 |
| AUTH-EXT-08 | GET /auth/profile | FR-1.6, FR-1.15 | TC-ACC-013, TC-ACC-024, TC-ACC-025 |
| AUTH-EXT-09 | PUT /auth/profile | FR-1.6, FR-1.15 | TC-ACC-013, TC-ACC-024, TC-ACC-025 |
| AUTH-EXT-10 | GET /auth/addresses | FR-1.16, FR-4.4 | TC-ACC-026, TC-ACC-027, TC-CHK-006 |
| AUTH-EXT-11 | POST /auth/addresses | FR-1.16, FR-4.3, FR-4.4 | TC-ACC-026, TC-ACC-027, TC-CHK-005, TC-CHK-006 |
| AUTH-EXT-12 | PUT /auth/addresses/{addressId} | FR-1.16 | TC-ACC-026, TC-ACC-027, TC-SEC-006 |
| AUTH-EXT-13 | DELETE /auth/addresses/{addressId} | FR-1.16 | TC-ACC-026, TC-ACC-027, TC-SEC-006 |
| §4.2 | Auth Service ↔ PostgreSQL | SRS §3.4 | TC-DB-001, TC-DB-006 |
| §4.3 | JWT Issuance / Verification | SRS §3.1.3, §3.6.3 | TC-INT-005, TC-SEC-001 |
| §4.4 | Auth Service ↔ Notification Component | FR-1.5, FR-1.17 | TC-ACC-012, TC-ACC-028, TC-INT-003, TC-INT-004 |
| AUTH-INT-01 | GET /internal/auth/addresses/{addressId} | FR-4.2, FR-4.4 | TC-CHK-004, TC-CHK-006 |

# 9. Approval

This Interface Control Document requires review and approval by the following stakeholders prior to implementation of any interface described herein.

| **Role**                             | **Name** | **Signature** | **Date** |
|--------------------------------------|----------|---------------|----------|
| Software Architect                   |          |               |          |
| Auth Service Lead Engineer           |          |               |          |
| Cart Service Lead Engineer           |          |               |          |
| Checkout/Order Service Lead Engineer |          |               |          |
| QA / Test Lead                       |          |               |          |
| Security Lead                        |          |               |          |
