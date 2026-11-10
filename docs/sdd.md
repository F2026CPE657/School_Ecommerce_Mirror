**Software Design Document**

for

**FreshCart — A Grocery E-Commerce Web Application**

Prepared in conformance with IEEE Std 1016-2009

Version 1.2

Document Status: Draft

Traceability Baseline: FreshCart SRS v1.2 (IEEE Std 830-1998), dated October 11, 2026

## Document Control

| **Version** | **Date** | **Author** | **Description of Change** |
|----|----|----|----|
| 1.2 (amended) | 2026-10-26 | Development Team | Conformance amendments: all five services described as built and implementing their ICDs (§1.2, §2.1, §2.2, §4.2–§4.4); Gateway routing, header forwarding, TLS, rate limiting, CORS, and health (own /health and /ready local, aggregation at GET /health/services) specified (§2.2, §2.3, §4.5.1, §5.2, §5.3); per-service schemas created by versioned up/down migrations that each service applies at startup, initdb.sql limited to database-level setup (§2.3); Product Search does not verify customer tokens (§2.5, §4.2); Cart stores session_token_hash and expires_at (§3.2); guest carts persist until GUEST_CART_TTL_SECONDS of inactivity and cart mutations return the full cart (§4.3); shared RS256 verifier used by every service and X-Internal-Key rules — credentials forwarded only to AUTH-INT-01 and CART-INT-01, PCAT-INT-01 and CHK-INT-01 key-only (§4.5.2); shared error handler (503 on database loss, 500 otherwise, 404 for unknown routes) and the single access-token failure rule (§5.4). Stage E: §2.2 packages/shared row lists the full shared API (error catalog, access-token middleware, internal-call headers, environment checks, HTTP/HTTPS server startup with TLS 1.2 minimum and graceful shutdown, test helpers); §4.5.1 adds Content-Type to forwarded and passed-back headers, 30 s downstream timeout (PROXY_TIMEOUT_MS) → 502, 1 MB body limit → 400, one per-source-IP rate-limit budget across all routed endpoints with RateLimit-* and Retry-After headers, CORS for any origin, npm run certs:generate, the TRUST_PROXY=uniquelocal caveat for Auth's per-IP lockout, and the /health/services status codes; §5.3 notes plain HTTP in development/integration unless a certificate is configured. |

## Table of Contents

- [1. Introduction](#1-introduction)
  - [1.1 Purpose](#11-purpose)
  - [1.2 Scope](#12-scope)
  - [1.3 Definitions, Acronyms, and Abbreviations](#13-definitions-acronyms-and-abbreviations)
  - [1.4 References](#14-references)
  - [1.5 Document Overview](#15-document-overview)
- [2. System Architecture Design](#2-system-architecture-design)
  - [2.1 Architectural Style](#21-architectural-style)
  - [2.2 Component Overview](#22-component-overview)
  - [2.3 Deployment View](#23-deployment-view)
  - [2.4 Use Case Realization](#24-use-case-realization)
  - [2.5 Actor-to-Service Responsibility Mapping](#25-actor-to-service-responsibility-mapping)
  - [2.6 FR-to-Component Traceability Matrix](#26-fr-to-component-traceability-matrix)
- [3. Data Design](#3-data-design)
  - [3.1 Domain Class Model](#31-domain-class-model)
  - [3.2 Data Dictionary](#32-data-dictionary)
  - [3.3 Data Ownership and Referential Integrity](#33-data-ownership-and-referential-integrity)
  - [3.4 Transaction and Consistency Boundaries](#34-transaction-and-consistency-boundaries)
- [4. Component-Level Design](#4-component-level-design)
  - [4.1 Auth Service](#41-auth-service)
  - [4.2 Product Search Service](#42-product-search-service)
  - [4.3 Cart Service](#43-cart-service)
  - [4.4 Checkout Service](#44-checkout-service)
  - [4.5 Cross-Cutting Components](#45-cross-cutting-components)
    - [4.5.1 API Gateway](#451-api-gateway)
    - [4.5.2 JWT Verification (Shared Library)](#452-jwt-verification-shared-library)
    - [4.5.3 Payment Integration Adapter](#453-payment-integration-adapter)
    - [4.5.4 Notification Component](#454-notification-component)
- [5. Interface Design](#5-interface-design)
  - [5.1 External System Interfaces](#51-external-system-interfaces)
  - [5.2 Internal API Contract Summary](#52-internal-api-contract-summary)
  - [5.3 Communication Protocol and Security](#53-communication-protocol-and-security)
  - [5.4 Error Handling and Response Format](#54-error-handling-and-response-format)

## 1. Introduction

### 1.1 Purpose

This Software Design Document (SDD) specifies the architectural, data, component-level, and interface design of FreshCart, a grocery e-commerce web application. It translates the functional requirements (FR-x.x) and non-functional requirements (NFR) established in the FreshCart Software Requirements Specification (SRS) v1.2 into an implementable design, expressed through structural and behavioral models. This document conforms to the content and organizational guidance of IEEE Std 1016-2009, IEEE Standard for Information Technology — Systems Design — Software Design Descriptions.

The intended audience is the same as that of the SRS: software architects, backend and frontend engineers, database administrators, quality assurance engineers, and project stakeholders responsible for implementing, testing, and maintaining FreshCart.

### 1.2 Scope

This SDD covers the design of the FreshCart backend system, decomposed into five independently deployable Node.js/TypeScript services — an API Gateway, Auth, Product Search, Cart, and Checkout — each packaged as its own Docker container, together with shared library code (packages/shared) and a single PostgreSQL database server shared by all services under a schema-per-service ownership model, as mandated by SRS §2.4 and §3.5.

This document does not redefine functional scope established in the SRS; every design element herein is traceable to one or more FR-x.x or NFR identifiers from that document. This SDD documents the microservices decomposition of FreshCart's API surface into five cooperating services behind a single public Gateway, consistent with the entity boundaries implied by SRS §3.4. As of this revision, all five services are implemented: Auth, Product Search, Cart, and Checkout implement every interface defined in their ICDs, and the Gateway routes client requests to them, terminates TLS, applies per-IP rate limiting, and aggregates service health.

### 1.3 Definitions, Acronyms, and Abbreviations

In addition to the terms defined in SRS §1.3 (SRS, API, JWT, REST, CRUD, SKU, Guest User, Registered User, FR, NFR, Docker, HTTPS), this document uses:

| **Term** | **Definition** |
|----|----|
| SDD | Software Design Document |
| BFF | Backend-for-Frontend (not used in this design; noted for future extensibility) |
| Bounded Context | A microservices design boundary within which a domain model is internally consistent |
| Saga | A sequence of local transactions coordinated across services to maintain data consistency without a distributed transaction manager |
| DTO | Data Transfer Object |
| UC-x | Use Case identifier, as defined in the Use Case Model (§2.4) |

### 1.4 References

- IEEE Std 1016-2009, IEEE Standard for Information Technology — Systems Design — Software Design Descriptions.

- IEEE Std 830-1998, IEEE Recommended Practice for Software Requirements Specifications.

- FreshCart Software Requirements Specification, Version 1.2, October 11, 2026.

- FreshCart Use Case Model (PlantUML), this document, §2.4.

- FreshCart Domain Class Model (PlantUML), this document, §3.1.

- RFC 7519, JSON Web Token (JWT).

- Express.js Official Documentation, https://expressjs.com/

- PostgreSQL Official Documentation, https://www.postgresql.org/docs/

- Docker Documentation, https://docs.docker.com/

### 1.5 Document Overview

Section 2 presents the system architecture: the microservices decomposition, deployment topology, and the use case realization model. Section 3 presents the data design: the domain class model, data dictionary, and cross-service data ownership. Section 4 presents component-level design for each service and cross-cutting component, with FR traceability. Section 5 presents interface design: external system interfaces, internal API contracts, and communication/security protocols.

## 2. System Architecture Design

### 2.1 Architectural Style

FreshCart is designed as a **set of small, independently deployable microservices**, superseding the single-process architecture originally sketched in an earlier revision of this document. Each of the four domain services — **Auth, Product Search, Cart, and Checkout** — is a Node.js/Express application written in TypeScript, corresponding to the functional areas identified in SRS §2.2, and runs in its own Docker container. A fifth service, the **API Gateway**, is the single public entry point for all client traffic; it is responsible for request routing to the four domain services, TLS termination, per-IP rate limiting, and aggregating and reporting the health of every service (§4.5.1). All five services live in a single repository organized as an npm workspace, and code shared across services — the database connection layer and migration runner, health-check handlers, error handling, JWT verification, the internal-key check, and process startup — is factored into a common packages/shared library rather than duplicated per service.

This design satisfies NFR §3.6.4 (Maintainability) through service-level separation rather than in-process code organization: each domain service is independently deployable, testable, and releasable, and the shared packages/shared library keeps cross-cutting concerns — database access, health/readiness checks, error handling, and startup — consistent across services without coupling their business logic. Clear routing, controller, and data-access layering (as NFR §3.6.4 requires) is still enforced within each individual service.

### 2.2 Component Overview

| **Component** | **Type** | **Responsibility** | **Primary FR Traceability** |
|----|----|----|----|
| **API Gateway** | Service (cross-cutting) | Single public entry point for all client traffic. Routes client requests to the four domain services (never /internal/\* paths), terminates TLS, and applies per-IP rate limiting. Its own /health and /ready report only the Gateway process (/ready does not depend on the database); GET /health/services reports the aggregated health of every service. | SRS §3.1.1, §3.1.4 |
| **Auth Service** | Domain Service | Registration, email verification, login, password reset, profile management, saved addresses, and token issuance. The only service that issues JWTs. | FR-1.1 – FR-1.18, FR-1.22 |
| **Account/Profile Sub-component** | Sub-component of Auth Service | Profile updates and saved-address management, within the Auth service's own schema. | FR-1.15 – FR-1.16 |
| **Product Search Service** | Domain Service | Catalog search, category browsing, filtering, product detail, and featured products. | FR-2.1 – FR-2.11 |
| **Cart Service** | Domain Service | Cart CRUD, guest/authenticated cart persistence, guest-cart merge at login, real-time pricing, and the pre-checkout availability check. Supplies the acting cart to Checkout through an internal route. | FR-3.1 – FR-3.6, FR-3.9, FR-3.12 |
| **Checkout Service** | Domain Service | Multi-step checkout (including guest checkout), address/payment selection, conversion of the cart into an order, order confirmation, cancellation, and status tracking. Looks up saved addresses from Auth through an internal route. | FR-1.19 – FR-1.21, FR-3.7, FR-3.8, FR-3.10, FR-3.11, FR-4.1 – FR-4.17 |
| **JWT Verification (shared)** | Cross-cutting (packages/shared) | One shared, stateless RS256 verifier and middleware, used by Auth, Cart, and Checkout alike: signature, issuer, expiration, and token-type validation against Auth's public key; no callback to Auth is required. | SRS §3.1.4, §3.6.3 |
| **Notification Component** | Cross-cutting (embedded) | Dispatches transactional email via the external Email Delivery Service (a stub in this release). Not one of the five deployable services; remains embedded within Auth and Checkout pending a dedicated placement decision. | FR-1.5, FR-1.17, FR-4.16 |
| **Payment Integration Adapter** | Sub-component of Checkout Service | Encapsulates communication with the external Payment Gateway (a stub in this release): tokenize/describe, authorize, and void. | FR-4.5, FR-4.6, FR-4.7, FR-4.8, SRS §3.1.3 |
| **packages/shared** | Shared library (npm workspace) | Database connection handling and the schema migration runner, health-check and readiness endpoints, the shared error handler and error-code catalog, JWT verification and access-token middleware, the X-Internal-Key check and internal-call header helper, required-environment-variable checks, and service startup (an HTTP server, or an HTTPS server accepting TLS 1.2 and above when a certificate is supplied, with graceful shutdown that closes the database pool when the service has one), reused by every service rather than duplicated; plus test helpers (test signing keys and tokens, the test internal key, migrated in-memory databases). | SRS §2.4, §3.5 |
| **PostgreSQL Data Layer** | Infrastructure | One Dockerized PostgreSQL server shared by all services, with one schema per owning service. Services normally use each other's data through internal routes; a service may also read or write another service's tables directly where that is simpler (see §3.3). | SRS §2.4, §3.4, §3.5 |

### 2.3 Deployment View

Consistent with SRS §2.4 and §3.5, the deployment topology differs between the development and integration environments, and from the minimal two-container topology originally described for the monolith:

- Development: a VS Code dev container plus a PostgreSQL container, both started by Docker Compose. Each of the four domain services can run on its own port (3001–3004) and the Gateway on port 3000, so a developer can reach any service either directly or through the Gateway.

- Integration (npm run integrate): every service runs in its own container, all built from one shared Dockerfile, against a freshly initialized database. The Gateway is reachable at localhost:8080 in this environment.

- A single PostgreSQL server container, with a persistent volume mounted outside the container lifecycle. Each service owns one schema (auth, search, cart, checkout), created and evolved by that service's own versioned up/down migration scripts (services/\<service\>/migrations), which a shared migration runner in packages/shared applies and records in the schema's schema_migrations table; .devcontainer/initdb.sql performs only database-level setup such as enabling extensions. Each service applies its own pending migrations at startup, before it begins serving requests, and connects with its own connection string (AUTH_DB_URL, SEARCH_DB_URL, CART_DB_URL, CHECKOUT_DB_URL) with search_path set to its schema.

- Every domain service exposes /health (confirms the process is running) and /ready (confirms it can reach the database), which container orchestration can use for restart and readiness decisions. The Gateway's own /health and /ready report only the Gateway process (its /ready does not depend on the database); the Gateway aggregates every service's health at GET /health/services (§4.5.1).

- All configuration — database connection details, JWT signing keys, the shared internal API key (§4.5.2), the Gateway's TLS certificate and key (§4.5.1), and payment-gateway and email stub settings — is supplied via environment variables, per SRS §3.5; nothing is hard-coded. Each developer generates their own development signing key pair locally (npm run keys:generate), which is git-ignored; production key pairs are held in a secret store, with the private key distributed only to the Auth service.

- Because each service now runs as its own deployable unit, inter-service calls that were previously in-process function calls (e.g., Checkout → Auth for a saved-address lookup) are now synchronous HTTP API calls between services over the internal Docker network. TLS is terminated at the Gateway (§4.5.1), so internal hops do not use TLS. This satisfies SRS §3.5's "containerizable in its entirety" requirement, now realized as five independently containerized services plus the database rather than the minimal two-container topology originally specified.

- This confirms that the design satisfies SRS §3.5's full containerization requirement across all five services plus the database, as detailed above.

### 2.4 Use Case Realization

The following use case model, derived jointly from SRS §3.2 (Functional Requirements) and §2.3 (User Characteristics), defines the actor-system interaction boundary now realized across the five-service architecture in §2.2 rather than within a single process; the use cases themselves are unchanged by the architectural decomposition.

@startuml

left to right direction

skinparam packageStyle rectangle

actor "Guest User" as Guest

actor "Registered Customer" as Customer

actor "System Administrator" as Admin

actor "Payment Gateway" as PayGW

actor "Email Delivery Service" as EmailSvc

Customer --\|\> Guest

rectangle FreshCart {

usecase "Register Account" as UC1

usecase "Verify Email" as UC2

usecase "Login" as UC3

usecase "Logout" as UC4

usecase "Reset Password" as UC5

usecase "Manage Profile" as UC6

usecase "Manage Saved Addresses" as UC7

usecase "Search Products" as UC8

usecase "Browse by Category" as UC9

usecase "Filter Products" as UC10

usecase "View Product Detail" as UC11

usecase "Add Item to Cart" as UC12

usecase "Remove Item from Cart" as UC13

usecase "Adjust Item Quantity" as UC14

usecase "Calculate Cart Total" as UC15

usecase "Perform Checkout" as UC16

usecase "Guest Checkout" as UC16G

usecase "Enter Shipping Address" as UC17

usecase "Select Payment Method" as UC18

usecase "Authorize Payment" as UC19

usecase "Confirm Order" as UC20

usecase "View Order History" as UC21

usecase "Track Order Status" as UC22

usecase "Send Notification Email" as UC23

usecase "Lock Account After Failed Attempts" as UC24

usecase "Update Order Status / Cancel Order" as UC25

}

Guest --\> UC1

Guest --\> UC8

Guest --\> UC9

Guest --\> UC10

Guest --\> UC11

Guest --\> UC12

Guest --\> UC13

Guest --\> UC14

Guest --\> UC16G

Customer --\> UC3

Customer --\> UC4

Customer --\> UC5

Customer --\> UC6

Customer --\> UC7

Customer --\> UC16

Customer --\> UC21

Customer --\> UC22

Admin --\> UC22

Admin --\> UC25

UC1 ..\> UC2 : \<\<include\>\>

UC1 ..\> UC23 : \<\<include\>\>

UC3 ..\> UC24 : \<\<extend\>\>

UC5 ..\> UC23 : \<\<include\>\>

UC12 ..\> UC15 : \<\<include\>\>

UC13 ..\> UC15 : \<\<include\>\>

UC14 ..\> UC15 : \<\<include\>\>

UC16 ..\> UC17 : \<\<include\>\>

UC16 ..\> UC18 : \<\<include\>\>

UC16 ..\> UC19 : \<\<include\>\>

UC16 ..\> UC20 : \<\<include\>\>

UC16G ..\> UC16 : \<\<extend\>\>

UC20 ..\> UC23 : \<\<include\>\>

UC25 ..\> UC23 : \<\<include\>\>

UC19 --\> PayGW

UC23 --\> EmailSvc

@enduml

### 2.5 Actor-to-Service Responsibility Mapping

| **Actor** | **Services Invoked** | **Trust Boundary** |
|----|----|----|
| Guest User | Product Search, Cart, Checkout (guest path) | Unauthenticated; issued a session token scoped to the Cart service. Product Search's public endpoints require no credential. |
| Registered Customer | Auth, Account/Profile, Product Search, Cart, Checkout | Authenticated via an RS256-signed JWT bearer token issued by the Auth service and verified independently by Auth, Cart, and Checkout against Auth's public key. Product Search does not verify customer tokens: its public endpoints ignore any Authorization header (Product Search ICD §4.4). |
| System Administrator / Support Staff | Checkout Service, through administrative tooling (out of scope per SRS §2.3): reads order status and applies status updates, including cancellation, through the internal route CHK-INT-01 (Checkout ICD §5.9) | Elevated privilege, not detailed in this SDD |
| Payment Gateway | Invoked by Payment Integration Adapter within Checkout Service | External system, HTTPS, invoked from within the Checkout service |
| Email Delivery Service | Invoked by Notification Component | External system, SMTP/HTTPS, invoked from the Notification component embedded in Auth and Checkout |

### 2.6 FR-to-Component Traceability Matrix

| **FR Range** | **Owning Service** |
|----|----|
| FR-1.1 – FR-1.14, FR-1.17, FR-1.18, FR-1.22 | Auth Service |
| FR-1.15 – FR-1.16 | Account/Profile Sub-Component (within Auth Service) |
| FR-1.19 – FR-1.21 | Checkout Service |
| FR-2.1 – FR-2.11 | Product Search Service |
| FR-3.1 – FR-3.6, FR-3.9, FR-3.12 | Cart Service |
| FR-3.7, FR-3.8, FR-3.10, FR-3.11 | Checkout Service |
| FR-4.1 – FR-4.17 | Checkout Service |

## 3. Data Design

### 3.1 Domain Class Model

The following domain model, derived from SRS §3.4 (Logical Database Requirements), defines the structural entities, attributes, and relationships realized by the data layer.

@startuml

skinparam classAttributeIconSize 0

class User {

\- id: UUID

\- email: String

\- password_hash: String

\- display_name: String

\- email_verified: Boolean

\- created_at: DateTime

\+ register(email, password, displayName): User

\+ authenticate(email, password): JWT

\+ resetPassword(token, newPassword): void

\+ requestPasswordReset(email): void

\+ updateProfile(fields): void

\+ listAddresses(): List\<Address\>

\+ saveAddress(address): Address

\+ deleteAddress(addressId): void

}

class Address {

\- id: UUID

\- line1: String

\- line2: String

\- city: String

\- region: String

\- postal_code: String

\- country: String

}

class Category {

\- id: UUID

\- name: String

\+ getSubcategories(): List\<Category\>

}

class Product {

\- id: UUID

\- sku: String

\- name: String

\- description: String

\- price: Decimal

\- brand: String

\- inventory_count: Integer

\+ search(query): List\<Product\>

\+ applyFilters(criteria): List\<Product\>

}

class ProductImage {

\- id: UUID

\- url: String

\- sort_order: Integer

}

class Cart {

\- id: UUID

\- session_token: String

\- status: String

\- created_at: DateTime

\+ addItem(product, quantity): void

\+ removeItem(product): void

\+ adjustQuantity(product, quantity): void

\+ calculateTotal(): Decimal

}

class CartItem {

\- id: UUID

\- quantity: Integer

\- unit_price_snapshot: Decimal

\- product_name_snapshot: String

}

class Order {

\- id: UUID

\- status: String

\- subtotal: Decimal

\- tax: Decimal

\- shipping_fee: Decimal

\- total: Decimal

\- contact_email: String

\- created_at: DateTime

\+ confirm(): void

\+ createFromCart(cart): Order

\+ updateStatus(status): void

\+ getStatus(): String

}

class OrderItem {

\- id: UUID

\- quantity: Integer

\- unit_price: Decimal

\- product_name: String

}

class OrderShippingAddress {

\- id: UUID

\- line1: String

\- line2: String

\- city: String

\- region: String

\- postal_code: String

\- country: String

\- source_address_id: UUID

}

class Payment {

\- id: UUID

\- gateway_reference: String

\- method: String

\- status: String

\- amount: Decimal

\- card_brand: String

\- card_last4: String

\+ authorize(): Boolean

\+ void(): Boolean

}

User "1" o-- "0..\*" Address : has saved \>

User "1" o-- "0..1" Cart : owns \>

User "1" o-- "0..\*" Order : places \>

Category "1" o-- "0..\*" Category : parent/child \>

Category "1" \*-- "0..\*" Product : contains \>

Product "1" \*-- "0..\*" ProductImage : has \>

Cart "1" \*-- "0..\*" CartItem : contains \>

CartItem "0..\*" --\> "1" Product : references \>

Order "1" \*-- "0..\*" OrderItem : contains \>

OrderItem "0..\*" --\> "1" Product : references \>

Order "1" \*-- "1" OrderShippingAddress : ships to \>

OrderShippingAddress "0..\*" ..\> "0..1" Address : copied from \>

Order "1" \*-- "1..\*" Payment : has \>

@enduml

### 3.2 Data Dictionary

| **Entity** | **Key Attributes** | **Constraints / Notes** | **Owning Service** |
|----|----|----|----|
| User | id (PK), email (unique), password_hash, display_name, email_verified, created_at | password_hash is a salted cryptographic hash (NFR §3.6.3); email uniqueness enforced at Auth Service, per FR-1.3 | Auth Service (auth schema) |
| Address | id (PK), user_id (FK), line1, line2, city, region, postal_code, country | Saved addresses of registered users only. Field completeness validated per FR-4.3. A selected address is copied into Order_Shipping_Address at checkout. | Auth Service (auth schema) |
| Category | id (PK), name, parent_category_id (FK, nullable, self-referencing) | Supports FR-2.3 hierarchical navigation | Product Search Service (search schema) |
| Product | id (PK), sku (unique), name, description, price, brand, category_id (FK), inventory_count | Indexed for full-text and fuzzy search (FR-2.2, FR-2.11) | Product Search Service (search schema) |
| Product_Image | id (PK), product_id (FK), url, sort_order | One product may have many images (FR-2.5) | Product Search Service (search schema) |
| Cart | id (PK), user_id (nullable, logical reference), session_token_hash (nullable), status, expires_at (nullable), created_at | user_id null indicates a guest cart, identified by its session token; only the token's SHA-256 hash (session_token_hash) is stored, and expires_at marks when an inactive guest cart lapses (FR-3.6) | Cart Service (cart schema) |
| Cart_Item | id (PK), cart_id (FK), product_id (logical reference), quantity, unit_price_snapshot, product_name_snapshot | Composite uniqueness on (cart_id, product_id). Price and name are captured when the item is added. | Cart Service (cart schema) |
| Order | id (PK), user_id (nullable, logical reference), shipping_address_id (FK → Order_Shipping_Address), contact_email, status, subtotal, tax, shipping_fee, total, created_at | user_id null for guest-checkout orders (FR-3.7). contact_email is the recipient of every order email: the account email (from the access token) for a registered user, or the guest's contact email. | Checkout Service (checkout schema) |
| Order_Shipping_Address | id (PK), line1, line2, city, region, postal_code, country, source_address_id (nullable) | Immutable point-in-time copy of the shipping address used by one order, for registered and guest orders alike. Later edits to a saved address do not change it. | Checkout Service (checkout schema) |
| Order_Item | id (PK), order_id (FK), product_id (logical reference), product_name, quantity, unit_price | unit_price and product_name are immutable snapshots taken at time of order | Checkout Service (checkout schema) |
| Payment | id (PK), order_id (FK), gateway_reference, method, status, amount, card_brand, card_last4 | No card number or security code is stored; card_brand and card_last4 are kept for display only (NFR §3.6.3). gateway_reference correlates to the external Payment Gateway transaction | Checkout Service (checkout schema) |

### 3.3 Data Ownership and Referential Integrity

Each service owns its own PostgreSQL schema: it creates and migrates the tables in it. References that stay within one schema are enforced foreign keys. References that cross a schema boundary — Cart_Item.product_id and Order_Item.product_id (products are owned by Product Search), and Cart.user_id and Order.user_id (users are owned by Auth) — are stored as plain identifiers without database foreign keys, so that each service's migrations stay independent and a placed order is never blocked or altered by later catalog changes. The service that writes such a reference checks it when writing: the Cart service validates a product through Product Search's internal route before adding it to a cart, and the Checkout service relies on the cart's availability re-check before payment and on the guarded inventory decrement inside the order transaction, which fails if a product no longer exists. Price snapshotting (unit_price_snapshot, unit_price) is retained at the point of cart addition and order creation respectively, so that later catalog price changes do not retroactively alter cart or order totals; this is a deliberate business rule.

Services normally reach each other's data through internal routes (§5.2), which are not exposed through the API Gateway. This is a convention, not a prohibition: a service may read or write another service's tables directly where that is simpler. The design does so in two places, both inside a Checkout transaction so that the writes commit together: order placement (§3.4), which decrements products.inventory_count and locks and clears the originating cart; and order cancellation, which, after voiding the payment authorization, restores products.inventory_count in the same transaction that sets the order to CANCELLED. Shipping addresses are handled by snapshot: when a registered customer selects a saved address, Checkout retrieves it from Auth's internal route, and at confirmation it copies the fields into its own Order_Shipping_Address row, which also holds a guest's typed-in address.

### 3.4 Transaction and Consistency Boundaries

SRS §3.4 requires that order placement — inventory decrement, order creation, payment recording, and cart clearing — be all-or-nothing. Because popular items such as milk or bananas appear in most carts, the Checkout service must not hold row locks on products while waiting on the payment gateway; it therefore authorizes payment before opening the database transaction:

1.  On confirmation, Checkout authorizes the payment through the Payment Integration Adapter outside any database transaction, using a gateway idempotency key tied to the checkout attempt. The call is bounded by an explicit timeout (default 10 seconds); if authorization fails or times out, no database state has changed, and a timed-out authorization is voided using the same idempotency key, as specified in the Checkout ICD.

2.  Once payment is authorized, Checkout opens a short local transaction that decrements inventory for each ordered product, creates the Order and Order_Item records, records the Payment, and clears the originating cart, then commits.

3.  If that transaction fails, it is rolled back so no partial state persists, and Checkout voids the authorization using the same idempotency key. If the void itself fails, the failure is logged; because the payment gateway is a stub in this release, no funds are held and no further action is needed.

Because no network call is made while the transaction is open, row locks on popular products are held for milliseconds rather than for the gateway's response time, so one slow gateway response cannot block other checkouts containing the same items; this protects the 2-second checkout target in SRS §3.3. The database writes remain all-or-nothing, satisfying SRS §3.4.

## 4. Component-Level Design

### 4.1 Auth Service

Responsibility: Identity lifecycle management — registration, verification, authentication, token issuance, profile and saved-address management, and account protection. Implemented as a Node.js/Express service in TypeScript, in its own Docker container, owning the auth schema.

| **Operation** | **Signature (from Domain Model)** | **FR Traceability** |
|----|----|----|
| Register | register(email, password, displayName): User | FR-1.1 – FR-1.6 |
| Authenticate | authenticate(email, password): JWT | FR-1.7 – FR-1.13 |
| Reset Password | resetPassword(token, newPassword): void | FR-1.18 |
| Request Password Reset | requestPasswordReset(email): void | FR-1.17 |
| Update Profile | updateProfile(fields): void | FR-1.15 |
| Manage Saved Addresses | listAddresses(), saveAddress(address), deleteAddress(addressId) | FR-1.16 |
| Lockout enforcement | Internal counter on failed authentication attempts | FR-1.14 |
| Logout | Refresh-token invalidation | FR-1.22 |

Design notes: password complexity validation (FR-1.4, including the rule that a password must not contain the local part of the user's email or the user's display name) and email uniqueness checks (FR-1.3) are enforced at this service boundary before persistence; passwords are stored only as salted bcrypt hashes. The service returns a generic authentication failure message regardless of whether the email or password was incorrect (FR-1.13). Login locks after 3 failed attempts in a row, counted both per account and per source IP address (FR-1.14). Auth is the only service that issues JWTs: access tokens are signed with a private RSA key (RS256) that only Auth holds, last 15 minutes, and are renewed via a refresh token (7-day lifetime) without requiring the user to log in again (FR-1.7 – FR-1.11); logging out cancels the refresh token (FR-1.22). Other services verify tokens themselves using the matching public key, with no call back to Auth (see §4.5.2). Until a user's email address is verified, the profile endpoints refuse the request (FR-1.6).

### 4.2 Product Search Service

Responsibility: Product discovery — search, browse, filter, and detail retrieval. Implemented as a Node.js/Express service in TypeScript owning the search schema. Its public endpoints require no authentication and ignore any Authorization header; its internal product route is protected only by X-Internal-Key (§4.5.2).

| **Operation** | **Signature** | **FR Traceability** |
|----|----|----|
| Search | search(query): List\<Product\> | FR-2.1, FR-2.2 |
| Filter | applyFilters(criteria): List\<Product\> | FR-2.4 |
| Category navigation | getSubcategories(): List\<Category\> | FR-2.3 |
| Pagination | Query-parameter-driven, applied at the data-access layer | FR-2.6 – FR-2.8 |
| Featured products | Curated query independent of search/filter path | FR-2.9 |
| Sorting | Query-parameter-driven sort order (price, name, relevance), applied at the data-access layer | FR-2.10 |
| Indexing | Search and filter indexes on Product, maintained as product data changes | FR-2.11 |

Design notes: to satisfy the SRS §3.3 performance targets (95% of requests \<500ms under nominal load), the Product entity's search fields (name, description) require a trigram or full-text index supporting fuzzy matching (FR-2.2, FR-2.11), category/price/brand filters require composite indexing to support the multi-criteria filtering path (FR-2.4) without full-table scans, and the supported sort keys (FR-2.10) should be backed by indexes so sorted, paginated results do not require full scans.

### 4.3 Cart Service

**Responsibility: Cart lifecycle for both guest and authenticated users, real-time pricing, guest-cart merge, and supplying cart contents to Checkout.**

| **Operation** | **Signature** | **FR Traceability** |
|----|----|----|
| Add item | addItem(product, quantity): Cart | FR-3.1 |
| Remove item | removeItem(product): Cart | FR-3.2 |
| Merge guest cart | Internal; performed when a request carries both an access token and a guest session token | FR-3.12 |
| Adjust quantity | adjustQuantity(product, quantity): Cart | FR-3.3 |
| Calculate total | calculateTotal(): Decimal | FR-3.4 |

Design notes: guest carts are identified by a session token, of which only the SHA-256 hash (session_token_hash) is stored, and persist until they have been inactive for GUEST_CART_TTL_SECONDS (default 86,400 seconds), after which they are marked EXPIRED (FR-3.6); authenticated carts are persisted against user_id across sessions and devices (FR-3.5). Quantity adjustments are validated against inventory_count via a synchronous API call to the Product Search service (FR-3.3), rather than an in-process check, now that the two live in separate services; the same availability check is performed again at the pre-checkout validation step (FR-3.9). The 1-second pricing-update target (SRS §3.3) constrains calculateTotal() to operate on already-cached line-item snapshots rather than re-querying the Product Search service on every mutation. Every cart mutation (add, adjust, remove) returns the full updated cart, including subtotal and item count (FR-3.4; Cart ICD CART-EXT-02 – CART-EXT-04). When a request carries both an access token and a guest session token, the guest cart is merged into the user's cart (Cart ICD §4.1). Converting a cart into an order is performed by the Checkout service inside its order transaction (§3.4, §4.4); the Cart service supplies the acting cart to Checkout through an internal route. Implemented as a Node.js/Express service in TypeScript owning the cart schema.

### 4.4 Checkout Service

**Responsibility:** Multi-step checkout orchestration, payment coordination, and order lifecycle tracking.

| **Operation** | **Signature** | **FR Traceability** |
|----|----|----|
| Confirm order | confirm(): void | FR-4.9 – FR-4.12 |
| Update status | updateStatus(status): void | FR-4.14 |
| Cancel order | updateStatus(CANCELLED): voids the authorization, then records CANCELLED and restores inventory in one transaction | FR-4.17 |
| Get status | getStatus(): String | FR-4.15 |
| Authorize payment | authorize(): Boolean (Payment) | FR-4.7 |
| Void payment | void(): Boolean (Payment) | FR-4.8 |
| Convert cart to order | createFromCart(cart): Order | FR-3.7, FR-3.8, FR-3.10, FR-3.11 |

Design notes: this service implements the multi-step wizard defined by UC16 (address → payment → review/confirm), including the guest-checkout extension path (UC16G). During the address step, it looks up the selected saved address through the Auth service's internal route (FR-4.4), and validates address fields locally with format (regular-expression) checks (FR-4.3); no external address-validation service is used. Order status transitions follow the enumeration placed → processing → shipped → delivered with a cancelled terminal branch (FR-4.14); a registered user can retrieve the current status directly (FR-4.15). The Payment Integration Adapter (§4.5.3) is used at two points: at step 2 (payment method) it only tokenizes or describes the selected method and charges nothing (FR-4.6); payment is authorized at confirmation and voided if the order cannot be completed (FR-4.7, FR-4.8), outside any database transaction, as described in §3.4. The adapter is designed with an explicit timeout (default 10 seconds) and circuit-breaker so a slow gateway cannot block a checkout request indefinitely (NFR §3.6.1). Order placement (FR-3.10, FR-3.11, FR-4.10, FR-4.11, FR-4.12, FR-4.13) follows the authorize-then-commit approach in §3.4. Checkout obtains the acting cart from the Cart service's internal route (CART-INT-01), sending X-Internal-Key and forwarding the caller's credential (§4.5.2). Every order email goes to orders.contact_email, which is copied at confirmation from the access token's email claim (registered) or the guest's contact email, so Checkout never needs to read Auth's users table. Cancelling an order (FR-4.17), which support staff do through administrative tooling, first voids its authorization outside any database transaction and then, in one short transaction, records the CANCELLED status and restores inventory (§3.3), so that, as at order placement, no gateway call is made while product rows are locked. Implemented as a Node.js/Express service in TypeScript owning the checkout schema.

### 4.5 Cross-Cutting Components

#### 4.5.1 API Gateway

The single public entry point for client traffic, running as its own Node.js/Express service in TypeScript, in its own Docker container. The Gateway exposes the API under /api only and routes it by path, removing the /api prefix before forwarding (so each service keeps its own paths): /api/auth/\* to the Auth service, /api/products and /api/categories to the Product Search service, /api/cart to the Cart service, and /api/checkout and /api/orders to the Checkout service. Every other GET or HEAD request (the web client's pages and files, such as / and /assets/\*) is forwarded unchanged to the Web service, a small container that serves the built web client; keeping the API under /api means the web client's page paths can never collide with API paths. It forwards the method, path, query string, body, and the Authorization, X-Cart-Session-Token, Idempotency-Key, Content-Type, and X-Forwarded-For headers (the client's IP is appended to any incoming X-Forwarded-For), and passes back the downstream status, body, and the Content-Type, Location, X-Cart-Session-Token, Idempotent-Replayed, and Server-Timing headers. Its CORS policy allows any origin (clients authenticate with bearer tokens, not cookies) and exposes X-Cart-Session-Token to the web client. /internal/\* and /api/internal/\* paths, any other /api path outside the routing table, and any non-GET/HEAD request outside /api are never routed and return 404 RESOURCE_NOT_FOUND. A downstream service that cannot be reached, or that does not answer within 30 seconds (PROXY_TIMEOUT_MS), yields 502 DEPENDENCY_UNAVAILABLE in the standard error format (§5.4), and a request body larger than 1 MB is rejected with 400 VALIDATION_ERROR before it is forwarded. TLS 1.2+ (SRS §3.1.4) is terminated by the Gateway itself, using Node's built-in https module with a minimum protocol version of TLS 1.2, whenever the certificate and key paths (TLS_CERT_PATH, TLS_KEY_PATH) are supplied by environment variables (setting only one of them is a startup error); in development a self-signed certificate can be generated locally with npm run certs:generate, in the same way as the JWT signing keys (npm run keys:generate), and the Gateway falls back to plain HTTP only where no certificate is configured, as in the default development and integration environments. The Gateway also applies general-purpose rate limiting per source IP: each source IP has one fixed-window budget shared across all routed API requests, whichever service they go to (requests for the web client's pages and files are not counted or limited: they are static, the same for everyone, and one page load is several requests) (RATE_LIMIT_MAX requests, default 100, per RATE_LIMIT_WINDOW_MS, default 60,000 ms); every routed response carries RateLimit-Limit, RateLimit-Remaining, and RateLimit-Reset headers, and a request over the budget receives 429 RATE_LIMITED with a Retry-After header giving the seconds until the window resets. The Gateway runs as a single replica, so the counters are kept in memory. Because clients reach the Auth service only through the Gateway, Auth's per-source-IP login lockout (FR-1.14) reads the client IP from X-Forwarded-For when TRUST_PROXY is set; the development and Kubernetes deployments set TRUST_PROXY=uniquelocal, which trusts every private-address hop, so a client that itself connects from a private network can supply its own X-Forwarded-For value — a production deployment should instead set TRUST_PROXY to the Gateway's address or hop count. For health reporting, the Gateway's own /health and /ready describe only the Gateway process — /ready has no database check, since the Gateway does not use the database — while GET /health/services queries every downstream service's /health and /ready (the four domain services and the Web service) and reports the aggregated result (200 when all are live and ready, 503 otherwise, listing each service's state).

#### 4.5.2 JWT Verification (Shared Library)

A shared library in packages/shared, not a standalone service, used by every service that requires authenticated context (Auth, Cart, and Checkout). Auth is the only service that issues tokens, signed with a private RSA key (RS256) that only Auth holds. Every service that accepts access tokens, Auth included, validates them with the same shared verifier, using the matching public key (JWT_PUBLIC_KEY), with no network call back to Auth — satisfying SRS §3.1.4 without introducing Auth as a synchronous dependency for every authenticated request. The verifier accepts only RS256-signed tokens that carry an exp claim that has not passed, whose issuer is freshcart-auth-service, and whose token_type is access; it yields the token's subject, email, and email-verified claims, and it distinguishes a missing, an invalid, and an expired token so that each service can return the codes given in §5.4. Shared middleware built on the verifier comes in a required form (the request is rejected without a valid token) and an optional form (a request without a token proceeds anonymously, as for guest carts). No symmetric (shared-secret) token signing is used anywhere. Per-resource ownership checks (NFR §3.6.3) are enforced by comparing the token's subject claim against the requested resource's owning user_id. Development key pairs are generated locally per developer (npm run keys:generate) and are git-ignored; production key pairs are held in a secret store, with the private key distributed only to the Auth service. Internal routes (§5.2) do not use a separate service token: every internal call sends a shared secret in the X-Internal-Key header, matching the INTERNAL_API_KEY environment variable that every service receives. The receiving service checks it with shared middleware from packages/shared, using a constant-time comparison, and rejects a missing or wrong key with 401 UNAUTHORIZED. The customer's own credential is forwarded only where the receiving service resolves or enforces ownership: AUTH-INT-01 (saved-address lookup) receives the customer's bearer access token, and CART-INT-01 (acting cart) receives the bearer access token and/or the X-Cart-Session-Token; the receiving service verifies the forwarded credential in the usual way. PCAT-INT-01 (product validation) and CHK-INT-01 (order status update) are key-only. The Gateway never routes /internal/\* paths.

#### 4.5.3 Payment Integration Adapter

Encapsulated within the Checkout service. Translates internal tokenize/describe, authorize, and void calls into the external Payment Gateway's API contract (SRS §3.1.3). No card numbers or security codes are retained; only the card brand and last four digits are stored, for display, as NFR §3.6.3 permits. In this release the gateway is a stub behind this adapter interface, returning simulated responses, so a real gateway can be swapped in later without changing the Checkout service.

#### 4.5.4 Notification Component

A shared, asynchronous dispatcher invoked by the Auth service (FR-1.5, FR-1.17) and the Checkout service (FR-4.16) to send transactional email via the external Email Delivery Service. Designed as fire-and-forget with retry, so that email delivery outages do not block the invoking service's primary transaction (NFR §3.6.1). The provided architecture breakdown does not list a dedicated notification service, so this remains embedded within Auth and Checkout rather than factored out as a sixth deployable service; that placement is noted here as an assumption, not a confirmed decision. In this release the Email Delivery Service is a stub that records messages rather than sending them.

## 5. Interface Design

### 5.1 External System Interfaces

| **Interface** | **Protocol** | **Direction** | **Purpose** | **Traceability** |
|----|----|----|----|----|
| PostgreSQL Database | TCP, PostgreSQL wire protocol (e.g., via pg) | Outbound (each service connects independently) | Persistent storage, one schema per owning service | SRS §3.1.3 |
| Payment Gateway API | HTTPS | Outbound (Checkout service only) | Payment tokenization, authorization, and void (a stub in this release) | SRS §3.1.3, FR-4.7, FR-4.8 |
| Email Delivery Service | SMTP or HTTPS transactional API | Outbound (Notification component, embedded in Auth and Checkout) | Verification, password reset, and order emails (a stub in this release) | SRS §3.1.3, FR-1.5, FR-1.17, FR-4.16 |

### 5.2 Internal API Contract Summary

Client-facing endpoints are exposed through the API Gateway using JSON over HTTPS, per SRS §3.1.1 and §3.1.4; in development each service can also be reached directly on its own port (§2.3). Representative endpoint groupings, derived from the FR set, are listed below; routes under /internal are service-to-service only, are never routed by the Gateway, and require the X-Internal-Key header (§4.5.2):

| **Service** | **Representative Endpoints** | **FR Traceability** |
|----|----|----|
| API Gateway | GET /health, GET /ready (Gateway process only), GET /health/services (aggregated health of every service) | SRS §3.6.2 |
| Auth Service | POST /auth/register, POST /auth/verify, POST /auth/login, POST /auth/refresh, POST /auth/logout, POST /auth/password-reset/request, POST /auth/password-reset/confirm, GET/PUT /auth/profile, GET/POST /auth/addresses, PUT/DELETE /auth/addresses/{id}, GET /internal/auth/addresses/{addressId} (internal) | FR-1.1 – FR-1.18, FR-1.22 |
| Product Search Service | GET /products?query=&category=&priceMin=&priceMax=&brand=&sort=&page=&pageSize=, GET /products/{id}, GET /categories, GET /categories/{id}, GET /products/featured, GET /internal/products/{productId} (internal) | FR-2.1 – FR-2.11 |
| Cart Service | GET /cart, POST /cart/items, PATCH /cart/items/{id}, DELETE /cart/items/{id}, GET /internal/carts/current (internal) | FR-3.1 – FR-3.6, FR-3.9, FR-3.12 |
| Checkout Service | POST /checkout/address, GET /checkout/payment-methods, POST /checkout/payment-method, GET /checkout/summary, POST /checkout/confirm, GET /orders, GET /orders/{id}, GET /orders/{id}/status, POST /internal/orders/{orderId}/status (internal) | FR-1.19 – FR-1.21, FR-3.7, FR-3.8, FR-3.10, FR-3.11, FR-4.1 – FR-4.17 |

### 5.3 Communication Protocol and Security

All client-to-Gateway communication occurs over HTTPS with TLS 1.2 or higher, per SRS §3.1.4. TLS is terminated at the Gateway; the development and integration environments serve plain HTTP (e.g., http://localhost:8080) unless a certificate is configured (§4.5.1). Gateway-to-service routing and all service-to-service calls use plain HTTP on the internal Docker network, which is not reachable from outside the host; in development, developers may also reach services directly over HTTP on their own ports (§2.3). Authenticated requests carry a bearer JWT, signed with RS256 by the Auth service and verified independently by each receiving service against Auth's public key with the shared verifier (§4.5.2), with no callback to Auth required. Service-to-service calls to /internal routes carry the X-Internal-Key header (§4.5.2). Request and response bodies use Content-Type: application/json. All user-supplied input is validated and sanitized server-side at each service boundary to mitigate injection attacks, per NFR §3.6.3.

### 5.4 Error Handling and Response Format

Per NFR §3.6.1, all services return structured error responses of the form:

```json
{
  "error": {
    "code": "STRING_ERROR_CODE",
    "message": "Human-readable description",
    "details": {}
  }
}
```

Internal implementation details (stack traces, database error text) are never exposed in responses. Every service uses the shared error handler in packages/shared, which always emits the format above: an error raised with a catalogued code is returned with that code's single HTTP status (the catalog is the union of the four ICD error catalogs, and each code maps to exactly one status); a lost or unreachable database connection (for example, connection refused, host not found, connection timeout, or connection terminated by the server) is returned as 503 SERVICE_UNAVAILABLE, meaning no change was made and the request may be retried; any other unexpected error is returned as 500 INTERNAL_ERROR; and a request for an unknown route returns 404 RESOURCE_NOT_FOUND.

Access-token failures follow one rule across the system, stated here once and referenced from each ICD. Auth Service endpoints that require an access token return 401 UNAUTHORIZED when no access token is presented, 401 TOKEN_INVALID when the token is malformed, has an invalid signature, or is not an access token, and 401 TOKEN_EXPIRED when it has expired (Auth ICD Table 6-1). All other services (Cart, Checkout) return 401 UNAUTHORIZED for any missing, invalid, or expired access token, without distinguishing the cause. An internal route returns 401 UNAUTHORIZED when the X-Internal-Key header is missing or wrong, or when a required forwarded credential is missing or invalid. Product Search's public endpoints do not verify access tokens and ignore any Authorization header. Authentication failures (FR-1.13) return a uniform INVALID_CREDENTIALS code regardless of whether the email or password was incorrect. Authorization failures on another user's resources (NFR §3.6.3) return a uniform 403 FORBIDDEN response without disclosing whether the resource exists.
