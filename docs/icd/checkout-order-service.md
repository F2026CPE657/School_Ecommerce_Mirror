**Interface Control Document**

for

**FreshCart Checkout/Order Service**

*Multi-Step Checkout, Payment Authorization, Order Confirmation, and Order Tracking Interfaces*

Prepared in conformance with IEEE Std 1016-2009 interface-design conventions

Traceable to: FreshCart SRS v1.2, FreshCart SDD v1.2, and FreshCart STP v1.1

Version 1.2 \| Document Status: Draft \| Date: October 11, 2026

# Document Control

| **Version** | **Date** | **Author** | **Description of Change** |
|----|----|----|----|
| 1.0 | 2026-09-22 | Quality Assurance / Architecture Team | Initial draft, derived from FreshCart SRS v1.0, SDD v1.0, and STP v1.0 |
| 1.1 | 2026-10-11 | Quality Assurance / Architecture Team | Re-baselined on SRS v1.1 and SDD v1.1 (independent services, schema per service, payment authorized before the order transaction). Shipping-address snapshots moved to the Checkout-owned order_shipping_addresses table; external address validation withdrawn (FR-4.3); uniform 403 FORBIDDEN for saved addresses; inventory decrement and cart clearing specified as the sanctioned cross-schema write; "web client" wording; FR references and RTM corrected. |
| 1.2 | 2026-10-11 | Quality Assurance / Architecture Team | Renumbered to SRS v1.2, in which compound functional requirements were split into single requirements and FR-1.14 was removed (cart persistence is now FR-3.5 only). FR references, Traces To rows, and the RTM updated accordingly. STP test case references updated to STP v1.1 numbering. |
| 1.2 (amended) | 2026-10-26 | Development Team | Conformance amendments: 401 UNAUTHORIZED for any missing/invalid/expired access token (SDD §5.4); CHK-EXT-02/03 identify the caller only (no CART-INT-01, no active cart required); contactEmail required for guests and ignored when authenticated; X-Internal-Key on every internal call, credential forwarded only to AUTH-INT-01 and CART-INT-01, CHK-INT-01 key-only; missing error rows added (CHK-EXT-01/04 INSUFFICIENT_INVENTORY, CHK-EXT-03 504, CHK-EXT-04 502, CHK-EXT-05 CART_EMPTY and 422, CHK-INT-01 504) and the 500/503/429 rule stated in §7; malformed order ids → 403 FORBIDDEN; CHK-INT-01 200 response body and target-status validation (PLACED → 400); idempotent replay stores only a successful 201; cart line name from cart_items.product_name_snapshot; checkout schema created by its own versioned migrations; CHK-EXT-06 empty/out-of-range pagination; payment adapter result shapes; Traces To and §10 RTM corrected (TC-SEC-006/007, TC-CHK-023, TC-INT-008). CHK-INT-01 502 also covers a void the gateway does not accept. Stage E: checkout_sessions.source_address_id and the session_token_hash lookup documented (§5.2), with order_items.position and line_total (§5.2, Table 6-4); Server-Timing: gateway;dur=\<ms\> response header specified for CHK-EXT-03, CHK-EXT-05, and CHK-INT-01 cancellation (§5.1.1, §8); order of checks stated (Idempotency-Key 400 before credential 401 on CHK-EXT-05; X-Internal-Key 401 first on CHK-INT-01) and unknown body fields rejected with 400 (§5.1.1); CHK-EXT-01 field trimming, length, and per-country postal-code formats; CHK-EXT-04 409 requiredStep ADDRESS case; requiredStep values listed (§4.2); CART-INT-01 401 mapped to 401 and its 5-second timeout (§5.3); CHK-INT-01 401 message, reason validation, re-check under lock, and known limitation for a cancellation racing a SHIPPED transition (§5.9); 429 described as one per-source-IP budget across all routed public endpoints, with Retry-After and RateLimit-* headers (§7, Table 7-1); unparseable JSON body → 400 (§7); Gateway TLS only when TLS_CERT_PATH/TLS_KEY_PATH are set, plain HTTP for development (§5.1, §9.1); CHK-EXT-06 ordering tiebreak and itemCount meaning. |

## Table of Contents

- [1. Introduction](#1-introduction)
  - [1.1 Purpose](#11-purpose)
  - [1.2 Scope](#12-scope)
  - [1.3 Definitions, Acronyms, and Abbreviations](#13-definitions-acronyms-and-abbreviations)
  - [1.4 References](#14-references)
  - [1.5 Document Overview](#15-document-overview)
  - [1.6 Design Baseline Alignment](#16-design-baseline-alignment)
- [2. Interface Overview](#2-interface-overview)
- [3. Interfacing Entities](#3-interfacing-entities)
- [4. Checkout Identification, Step Sequencing, and Transaction Model](#4-checkout-identification-step-sequencing-and-transaction-model)
  - [4.1 Identification and Trust Model](#41-identification-and-trust-model)
  - [4.2 Checkout Step Sequencing](#42-checkout-step-sequencing)
  - [4.3 Order Confirmation Transaction Boundary](#43-order-confirmation-transaction-boundary)
- [5. Detailed Interface Specifications](#5-detailed-interface-specifications)
  - [5.1 External Interface: Client ↔ Checkout/Order Service (via API Gateway)](#51-external-interface-client-checkoutorder-service-via-api-gateway)
    - [5.1.1 Base Paths and Conventions](#511-base-paths-and-conventions)
  - [5.2 Internal Interface: Checkout/Order Service ↔ PostgreSQL Database](#52-internal-interface-checkoutorder-service-postgresql-database)
  - [5.3 Consumed Interface: Checkout/Order Service → Cart Service (Order Conversion)](#53-consumed-interface-checkoutorder-service-cart-service-order-conversion)
  - [5.4 Consumed Interface: Checkout/Order Service → Auth Service](#54-consumed-interface-checkoutorder-service-auth-service)
  - [5.5 Cross-Schema Write: Checkout/Order Service → Product Search Service (Inventory Decrement and Restore)](#55-cross-schema-write-checkoutorder-service-product-search-service-inventory-decrement-and-restore)
  - [5.6 External Interface: Payment Integration Adapter → Payment Gateway](#56-external-interface-payment-integration-adapter-payment-gateway)
    - [5.6.1 Adapter Operations](#561-adapter-operations)
    - [5.6.2 External Call Constraints](#562-external-call-constraints)
    - [5.6.3 Outcome Mapping](#563-outcome-mapping)
  - [5.7 Withdrawn: Address Validation Service](#57-withdrawn-address-validation-service)
  - [5.8 Internal Interface: Checkout/Order Service → Notification Component](#58-internal-interface-checkoutorder-service-notification-component)
  - [5.9 Internal Interface: Order Status Update (Administrative / Fulfilment)](#59-internal-interface-order-status-update-administrative-fulfilment)
- [6. Data Element Definitions](#6-data-element-definitions)
  - [6.1 Checkout Session Representation (Table 6-1)](#61-checkout-session-representation-table-6-1)
  - [6.2 Order Representation (Table 6-2)](#62-order-representation-table-6-2)
  - [6.3 Order Entity (Table 6-3)](#63-order-entity-table-6-3)
  - [6.4 Order Item Entity (Table 6-4)](#64-order-item-entity-table-6-4)
  - [6.5 Payment Entity (Table 6-5)](#65-payment-entity-table-6-5)
  - [6.6 Order Status Lifecycle (Table 6-6)](#66-order-status-lifecycle-table-6-6)
  - [6.7 Monetary Computation Rules (Table 6-7)](#67-monetary-computation-rules-table-6-7)
- [7. Common Error Response Format and Error Code Catalog](#7-common-error-response-format-and-error-code-catalog)
  - [7.1 Error Code Catalog (Table 7-1)](#71-error-code-catalog-table-7-1)
- [8. Performance and Reliability Interface Considerations](#8-performance-and-reliability-interface-considerations)
  - [8.1 Reliability and Graceful Degradation](#81-reliability-and-graceful-degradation)
- [9. Security Considerations](#9-security-considerations)
  - [9.1 Transport Security](#91-transport-security)
  - [9.2 Payment Data Handling](#92-payment-data-handling)
  - [9.3 Order Ownership and IDOR Controls](#93-order-ownership-and-idor-controls)
  - [9.4 Input Validation and Injection Mitigation](#94-input-validation-and-injection-mitigation)
  - [9.5 Internal Trust Boundary](#95-internal-trust-boundary)
  - [9.6 Replay and Double-Submission Protection](#96-replay-and-double-submission-protection)
- [10. Requirements Traceability Matrix](#10-requirements-traceability-matrix)
- [11. Approval](#11-approval)

# 1. Introduction

## 1.1 Purpose

This Interface Control Document (ICD) defines, in complete and unambiguous detail, every external and internal interface exposed and consumed by the Checkout/Order Service of the FreshCart grocery e-commerce web application. It specifies the request and response contracts, data element formats, protocols, error conditions, and consistency and security controls governing purchase activity in the system — the multi-step checkout wizard (shipping address, payment selection, order review and confirmation), guest checkout, payment authorization and void through the external Payment Gateway (a stub in this release), conversion of the shopping cart into a persistent order, order-event email notification, and order history and status tracking — so that client engineers, backend engineers for the cooperating modules (Cart Service, Auth Service, Product Search Service), database administrators, and quality assurance engineers can implement, integrate with, and verify the Checkout/Order Service without ambiguity. This document is written to be traceable, interface by interface, to the functional requirements (FR-x.x) of the FreshCart Software Requirements Specification (SRS), the architectural and component-level design of the FreshCart Software Design Document (SDD), and the test cases of the FreshCart Software Test Plan (STP).

This ICD does not redefine functional scope established in the SRS or architectural decisions established in the SDD; it elaborates the interface-level detail — headers, payload schemas, status codes, step-sequencing rules, idempotency semantics, and the transaction boundary around order confirmation — that those documents describe at a narrative level but do not fully specify.

## 1.2 Scope

This document covers all interfaces in which the Checkout/Order Service is a party, specifically:

- The external client-facing REST interface exposed through the API Gateway, covering shipping-address submission, payment-method listing and selection, order-summary review, order confirmation, order history, order detail, and order status, for both guest and registered users where applicable (SRS §3.2.4, FR-1.19, FR-1.20, FR-1.21, FR-3.7 through FR-3.11, FR-4.1 through FR-4.17).

- The internal data-persistence interface between the Checkout/Order Service and its own "checkout" schema (the Orders, Order_Items, and Payments entities, the order shipping-address snapshots, and the supporting checkout-session, status-history, and idempotency records) within the shared, Dockerized PostgreSQL server, together with the direct writes to the cart and search schemas made by the order-placement and order-cancellation transactions (SRS §3.4, §3.5; SDD §2.3, §3.2, §3.3, §3.4).

- The internal routes the Checkout/Order Service consumes on the Cart Service (CART-INT-01, acting-cart resolution and availability re-check) and the Auth Service (AUTH-INT-01, saved-address retrieval), the shared JWT verification library, and the direct cross-schema writes through which the order-placement transaction clears the cart (CART-INT-02) and decrements inventory and the order-cancellation transaction restores inventory (SDD §2.3, §3.3, §3.4, §4.4). The Cart and Auth interfaces are owned and specified by their respective ICDs and are summarized here from the Checkout/Order Service's point of view as a consumer.

- The external interface to the Payment Gateway (a stub in this release), encapsulated by the Payment Integration Adapter (SRS §2.5, §3.1.3; SDD §4.5.3). No external address-validation service is used (FR-4.3).

- The internal, asynchronous interface to the Notification Component used to dispatch order-confirmation and order-status emails (FR-4.16; SDD §4.5.4), and the internal order-status update interface through which order lifecycle transitions, including cancellation, are applied (FR-4.14, FR-4.17).

Interfaces owned exclusively by the Auth Service, Cart Service, or Product Search Service that do not involve the Checkout/Order Service are out of scope for this document and are addressed in their own respective ICDs. The administrative tooling used by System Administrator / Support Staff to drive order-status transitions is itself out of scope (SRS §2.3); this document specifies only the interface that tooling invokes. The internal implementation of third-party providers, the business rules used to rate tax and shipping, and the visual design of the web client are out of scope, consistent with SRS §3.1.1 and STP §4.

## 1.3 Definitions, Acronyms, and Abbreviations

| **Term** | **Definition** |
|----|----|
| ICD | Interface Control Document |
| SRS | FreshCart Software Requirements Specification, Version 1.2 |
| SDD | FreshCart Software Design Document, Version 1.2 |
| STP | FreshCart Software Test Plan, Version 1.1 |
| Service (in this ICD) | An independently deployable Node.js/TypeScript service running in its own Docker container (SDD §2.1). Calls between services use internal routes that carry the shared X-Internal-Key header and, where they act for a customer, the customer's forwarded credential (SDD §4.5.2). |
| Checkout Session | A short-lived, server-side record of the progress of one checkout attempt against one active cart, holding the selected shipping address, payment selection, and current step (§4.2, Table 6-1) |
| Summary Version | An opaque value, returned with the order summary, that fingerprints exactly what the customer reviewed; it must be echoed on confirmation so that the order placed matches the summary presented (FR-4.9) |
| Idempotency Key | A client-generated UUID sent on order confirmation so that a retried request returns the original result rather than creating a second order or a second payment authorization |
| Checkout Attempt Key | The value sent to the Payment Gateway as its idempotency key for one confirmation attempt, derived from the checkout session identifier and the client's Idempotency-Key, so that a retried authorization or void cannot take effect twice (SDD §3.4) |
| Payment Token | An opaque, single-use token issued by the Payment Gateway's client-side SDK that represents the customer's payment instrument; FreshCart never receives raw card data |
| Authorization / Void | Payment Gateway operations that, respectively, reserve funds and release a reservation. In this release the gateway is a stub, so no real funds are involved and no capture is performed. |
| Price Snapshot | The unit price captured on a cart item at add-time (Cart Service ICD Table 6-2) and copied immutably into the order item at confirmation (SRS §3.4) |
| Address Snapshot | An immutable copy of the shipping address written at confirmation to the Checkout/Order Service's own order_shipping_addresses table and referenced by the order, so that later edits to a saved address do not alter a placed order (SDD §3.3) |
| Circuit Breaker | A fault-tolerance mechanism that stops calling a failing dependency for a cool-down period after repeated failures, returning an immediate error instead |
| FR | Functional Requirement, as identified in the SRS |
| NFR | Non-Functional Requirement, as identified in the SRS |
| TC | Test Case identifier, as defined in the STP |
| IDOR | Insecure Direct Object Reference — an authorization vulnerability class in which a user accesses a resource they do not own |
| UUID | Universally Unique Identifier |
| TLS | Transport Layer Security |

## 1.4 References

- FreshCart Software Requirements Specification (SRS), Version 1.2, October 11, 2026.

- FreshCart Software Design Document (SDD), Version 1.2, conforming to IEEE Std 1016-2009.

- FreshCart Software Test Plan (STP), Version 1.1, conforming to IEEE Std 829-2008, October 11, 2026.

- FreshCart Auth Service ICD, Version 1.2, October 11, 2026 (JWT issuance/verification scheme, §4.3; AUTH-INT-01 saved-address retrieval, §4.5; AUTH-EXT-01 registration).

- FreshCart Cart Service ICD, Version 1.2, October 11, 2026 (cart identification model, §4; CART-INT-01 and CART-INT-02, §5.4).

- FreshCart Product Search Service ICD, Version 1.2, October 11, 2026 (PCAT-INT-01; §4.5, inventory-decrement cross-schema write).

- IEEE Std 1016-2009, IEEE Standard for Information Technology — Systems Design — Software Design Descriptions.

- RFC 7519, JSON Web Token (JWT), Internet Engineering Task Force.

- ISO 3166-1 (country codes) and ISO 4217 (currency codes).

- Documentation of the payment gateway that will replace the release stub (to be finalized during vendor selection, per STP §1.4).

- Express.js Official Documentation, https://expressjs.com/

- PostgreSQL Official Documentation, https://www.postgresql.org/docs/

- Docker Documentation, https://docs.docker.com/

## 1.5 Document Overview

Section 2 provides an overview of the Checkout/Order Service's interface context. Section 3 summarizes all interfacing entities and the direction of each interface. Section 4 defines the identification and trust model, the checkout step-sequencing rules, and the order-confirmation transaction boundary that underlie every interface in this document. Section 5 provides the detailed specification of every external, internal, and consumed interface, including request/response schemas and error conditions. Section 6 defines every data element and structure referenced by those interfaces. Section 7 specifies the common error-response format and the complete Checkout/Order Service error-code catalog. Section 8 addresses interface-level performance and reliability constraints. Section 9 addresses interface-level security controls. Section 10 provides a requirements traceability matrix linking each interface to its governing FR(s) and STP test case(s). Section 11 records document approval.

## 1.6 Design Baseline Alignment

Version 1.0 of this ICD was written against SDD v1.0, which described a single Node.js/Express application with one shared schema and in-process calls. SDD v1.2 and SRS v1.2 replace that baseline with independently deployable services behind an API Gateway, a schema per service, payment authorization before the order transaction, and local-only address validation. This revision adopts the v1.2 baseline throughout. Table 1-1 records each change and its disposition.

| **Topic** | **Checkout ICD v1.0** | **SRS v1.2 / SDD v1.2 Baseline** | **Disposition in this ICD (v1.2)** |
|----|----|----|----|
| Deployment unit | In-process modules of one Express application; client requests dispatched by an in-process Routing Layer | Five independently deployable services behind an API Gateway; inter-service calls are plain HTTP over the internal network (SDD §2.1, §2.3, §5.3) | Checkout/Order is its own service; client traffic arrives through the API Gateway (§5.1); Cart and Auth are called through their internal routes (§5.3, §5.4). |
| Payment authorization timing | Authorized inside the order transaction | Authorized before the transaction opens; voided if the transaction fails (SRS §3.4, FR-4.7, FR-4.8; SDD §3.4) | §4.3 and §5.6 rewritten; no external call is made while the order transaction is open. |
| Inter-service authentication | None (in-process calls) | Client JWTs (RS256) verified locally by each service; internal routes protected by a shared X-Internal-Key header, with the customer's credential forwarded (SDD §4.5.2) | Every internal call carries X-Internal-Key; the customer's credential is forwarded only to CART-INT-01 and AUTH-INT-01, and CHK-INT-01 accepts the key alone (§9.5). |
| Data ownership | Single schema; enforced foreign keys; DATABASE_URL | Schema per owning service; cross-schema references are logical; internal routes by convention, with direct cross-schema writes where simpler (SDD §3.3) | Own "checkout" schema, created by the service's own versioned migrations, via CHECKOUT_DB_URL; cross-schema references are logical (§5.2); the order-placement and order-cancellation transactions write the cart and search schemas directly. |
| Shipping-address snapshot | Snapshot rows written to the Auth-owned addresses table with user_id = null | Checkout keeps its own point-in-time copy of the address (SDD §3.3); Auth addresses.user_id is NOT NULL | New order_shipping_addresses table owned by Checkout (§5.2); Checkout never writes the addresses table. |
| Address validation | External address-validation service (§5.7) with an UNVERIFIED fallback | Format (regular-expression) checks only; no external service (SRS FR-4.3; SDD §4.4) | §5.7 withdrawn; addressValidation field and ADDRESS_UNDELIVERABLE removed; the STP address-validation test cases are retired (STP v1.1). |
| Inventory decrement | In-process call to a proposed PCAT-INT-02 inside the order transaction | Direct write to products inside the order transaction (SDD §3.3) | PCAT-INT-02 proposal withdrawn; §5.5 specifies the write. The module is named Product Search Service throughout. |
| Payment capture and reconciliation | Capture on transition to SHIPPED and an operational reconciliation procedure (carried through v1.1) | Stub gateway that tokenizes, authorizes, and voids only (SRS §2.5) | Capture, PAYMENT_CAPTURE_FAILED, and the reconciliation procedure removed; a failed void is logged (§5.6.3). |

*Table 1-1 — Changes from the v1.0 baseline and their dispositions*

Where this ICD introduces supporting data elements not enumerated in the SRS §3.4 minimum data model (order_shipping_addresses, checkout_sessions, order_status_history, idempotency_keys, and the orders.currency, order_items.product_name, payments.card_brand, and payments.card_last4 attributes), they are marked as supporting elements in §5.2 and §6 and are required only to realize the interfaces defined here.

Both open items carried by v1.1 are resolved in this revision: the acting cart is obtained from the Cart Service's CART-INT-01, which resolves it from the customer's forwarded credential (§4.1, §5.3), and inventory is restored on cancellation by a direct write in the cancellation transaction (§5.5, §5.9).

# 2. Interface Overview

The Checkout/Order Service is one of four domain services in the FreshCart architecture (SDD §2.1–§2.2), responsible for multi-step checkout orchestration, payment coordination, and the order lifecycle. It is the sole owner of the Order, Order_Item, and Payment entities defined in SRS §3.4 and SDD §3.2 and of the order shipping-address snapshots, and it encapsulates the Payment Integration Adapter (SDD §4.5.3). At order confirmation it first authorizes payment through the adapter, then runs one short database transaction that decrements inventory, creates the order, records the payment, and clears the originating cart (SDD §3.4). It reads carts from the Cart Service and saved shipping addresses from the Auth Service through their internal routes, and dispatches order emails through the Notification Component.

The diagram below summarizes the Checkout/Order Service's interface context:

![Diagram](../images/icd-checkout-order-service/media/image6.png)

```
Web Client (Guest or Registered)
      | HTTPS (TLS 1.2+), JSON
      | Authorization: Bearer <accessToken>   (registered)
      | X-Cart-Session-Token: <token>         (guest)
      v
API Gateway ----> Checkout/Order Service ----> PostgreSQL ("checkout" schema*)
                         |
                         +-- HTTP -------> Cart Service  (CART-INT-01)
                         +-- HTTP -------> Auth Service  (AUTH-INT-01)
                         +-- local -----> JWT verification (Auth public key)
                         +-- embedded --> Payment Integration Adapter
                         |                     +--HTTPS--> Payment Gateway
                         +-- async -------> Notification Component
                                               +--> Email Delivery Service
Admin / Fulfilment Tooling --internal--> Checkout/Order Service (CHK-INT-01)
* The order-placement transaction also clears the cart (cart schema) and decrements inventory (search schema); the order-cancellation transaction restores inventory (search schema); SDD §3.3.
```

# 3. Interfacing Entities

Table 3-1 summarizes every entity that interfaces with the Checkout/Order Service, the nature of the interface, and the section of this document in which it is fully specified.

| **Interfacing Entity** | **Interface Type** | **Direction (relative to Checkout/Order Service)** | **Specified In** |
|----|----|----|----|
| Web Client (via API Gateway) | External, synchronous REST/JSON over HTTPS | Inbound | §5.1 |
| PostgreSQL Database ("checkout" schema, Docker container) | Internal, synchronous, PostgreSQL wire protocol; the order-placement and order-cancellation transactions also write the cart and search schemas (SDD §3.3) | Outbound | §5.2 |
| Cart Service | Internal route over the container network with X-Internal-Key and the forwarded customer credential (CART-INT-01); direct write in the order transaction (CART-INT-02) | Outbound (consumed; owned by the Cart Service ICD) | §5.3 |
| Auth Service and JWT Verification Middleware | Internal route over the container network with X-Internal-Key and the forwarded access token (AUTH-INT-01); local, stateless token verification | Outbound (consumed; owned by the Auth Service ICD) | §5.4 |
| Product Search Service | Direct writes to products.inventory_count within the order-placement and order-cancellation transactions (no HTTP interface) | Outbound | §5.5 |
| Payment Gateway (via Payment Integration Adapter) | External, synchronous HTTPS (a stub in this release), timeout- and circuit-breaker-bounded | Outbound | §5.6 |
| Notification Component | Internal, asynchronous, fire-and-forget with retry, dispatched after commit | Outbound | §5.8 |
| Administrative / Fulfilment Tooling | Internal route (X-Internal-Key only), not exposed through the API Gateway | Inbound (order-status updates) | §5.9 |

# 4. Checkout Identification, Step Sequencing, and Transaction Model

Three rules govern every interface in §5.1 and are therefore defined once here rather than repeated within each endpoint: how the acting cart and customer are identified (§4.1), the order in which checkout steps may be performed (§4.2), and the transaction boundary within which an order is created (§4.3).

## 4.1 Identification and Trust Model

The Checkout/Order Service reuses, with one difference noted in the Guest row below, the guest/authenticated identification scheme defined in Cart Service ICD §4, because a checkout is always a checkout of the caller's active cart. No checkout endpoint accepts a cartId; the cart is always implicit in the caller's credential. CHK-EXT-01, CHK-EXT-04, and CHK-EXT-05 obtain the acting cart from the Cart Service's CART-INT-01 by forwarding the client's credential (§5.3). CHK-EXT-02 and CHK-EXT-03 use the credential for identification only: any valid access token or a guest session token is accepted, CART-INT-01 is not invoked, and no active cart is required (CHK-EXT-03 locates the caller's open checkout session from the identity recorded by CHK-EXT-01, §5.2).

| **Mode** | **Identifying Credential** | **Endpoints Available** | **Resolution Rule** |
|----|----|----|----|
| Authenticated | Authorization: Bearer \<accessToken\> (JWT issued by the Auth Service) | All of §5.1 (CHK-EXT-01 through CHK-EXT-08) | The JWT is verified per Auth Service ICD §4.3 and §5.4. The acting customer is the token's sub claim; the acting cart is the user's ACTIVE cart as resolved by the Cart Service (§5.3). |
| Guest | X-Cart-Session-Token: \<opaque token\> (issued by the Cart Service) | CHK-EXT-01 through CHK-EXT-05 only (guest checkout, FR-3.7) | On CHK-EXT-01, CHK-EXT-04, and CHK-EXT-05 the acting cart is the ACTIVE guest cart that the Cart Service resolves from the token (§5.3). Unlike the Cart Service, the Checkout/Order Service never creates a cart: an absent token, or on those three endpoints a token that resolves no ACTIVE guest cart, returns 401 UNAUTHORIZED. |

Per SDD §5.4, the Checkout/Order Service returns 401 UNAUTHORIZED for any missing (where required), malformed, wrongly signed, wrong-type, or expired access token; unlike the Auth Service, it does not distinguish TOKEN_INVALID or TOKEN_EXPIRED. A request to a checkout endpoint carrying neither credential also returns 401 UNAUTHORIZED.

A request that supplies both headers is treated as authenticated. The Checkout/Order Service forwards both headers to CART-INT-01, so if the guest token still resolves an ACTIVE guest cart, the Cart Service first merges it into the user's cart (Cart Service ICD §4.1) and the checkout continues with the merged cart; because the cart changed, any summary already issued becomes stale (§4.2). The order-history and order-status endpoints (CHK-EXT-06 through CHK-EXT-08) require an access token, because FR-1.20, FR-1.21, and FR-4.15 grant those capabilities to registered users only; a guest receives the full order confirmation in the CHK-EXT-05 response and by email (FR-4.10, FR-4.11, FR-4.12, FR-4.16).

![Diagram](../images/icd-checkout-order-service/media/image5.png)

## 4.2 Checkout Step Sequencing

FR-4.1 requires a multi-step checkout, and STP TC-CHK-001, TC-CHK-002 requires that the customer not be able to advance until the current step has been verified. The Checkout/Order Service enforces this server-side through a checkout session (Table 6-1) keyed to the acting cart, so that the rule holds regardless of client behavior:

- **Ordering.** Payment selection (CHK-EXT-03) requires a completed address step; the summary (CHK-EXT-04) requires a completed payment step; confirmation (CHK-EXT-05) requires a summary issued for the current state. An out-of-order call returns 409 CHECKOUT_STEP_OUT_OF_ORDER, with details.requiredStep naming the step that must be completed first (ADDRESS, PAYMENT, or REVIEW).

- **Invalidation.** Re-submitting an earlier step invalidates every later one: a new address clears the payment selection and summary; a new payment selection clears the summary. Any change to cart contents made through the Cart Service after a summary is issued changes the summary fingerprint, so a subsequent confirmation returns 409 SUMMARY_STALE.

- **Lifetime.** A checkout session expires after CHECKOUT_SESSION_TTL_SECONDS (default 1,800 seconds; environment variable, per SRS §3.5), measured from its most recent successful step. Calls against an expired session return 410 CHECKOUT_SESSION_EXPIRED, and the stored payment token is discarded. A new CHK-EXT-01 call starts a fresh session.

- **Cardinality.** At most one non-terminal checkout session exists per cart; CHK-EXT-01 creates it on first use and updates it thereafter.

![Diagram](../images/icd-checkout-order-service/media/image9.png)

## 4.3 Order Confirmation Transaction Boundary

SRS §3.4 requires inventory decrement, order creation, payment recording, and cart clearing to commit in a single all-or-nothing database transaction, with payment authorized before that transaction opens so that no external call is made while database locks are held; STP TC-DB-002 verifies the atomicity. CHK-EXT-05 realizes the SDD §3.4 sequence as follows:

1.  On receipt of a valid confirmation request (§5.1, CHK-EXT-05), the Checkout/Order Service reads the acting cart through CART-INT-01 (§5.3), which re-validates availability (FR-3.9), and confirms that the cart, address, payment selection, tax, and shipping still match the summaryVersion the customer reviewed; otherwise it returns 409 SUMMARY_STALE. No database transaction is open yet.

2.  It authorizes payment for the order total through the Payment Integration Adapter (§5.6), outside any database transaction, using the checkout attempt key as the gateway idempotency key and bounded by PAYMENT_GATEWAY_TIMEOUT_MS (default 10 seconds). A decline, timeout, or unavailable gateway ends the request here with no database change (402, 504, or 502); a timed-out authorization is voided under §5.6.3.

3.  Once payment is authorized, it opens a short local transaction that locks the originating cart row (SELECT … FOR UPDATE) and confirms it is still ACTIVE and unchanged; decrements inventory for every line (§5.5); writes the order_shipping_addresses snapshot; inserts the Order (status PLACED, with contact_email set from the access token's email claim or the guest's contact email) and its Order_Item rows, copying each cart line's name (cart_items.product_name_snapshot) and unit_price_snapshot into order_items.product_name and order_items.unit_price; inserts the Payment row (status AUTHORIZED, with card brand and last four digits as the only card data); clears the cart (CART-INT-02, §5.3; FR-3.11); marks the checkout session CONFIRMED; stores the 201 response in idempotency_keys (§9.6); and commits. No network call is made while this transaction is open, so row locks on popular products are held only for local processing (SDD §3.4).

4.  If that transaction fails for any reason (insufficient inventory, a cart that changed or was already converted, or any other error), it is rolled back: no Order, Order_Item, Payment, address-snapshot, or idempotency row is persisted, inventory is unchanged, and the cart and checkout session remain intact so the customer can correct the problem and retry (NFR §3.6.1; STP TC-INT-002, TC-REL-002). The service then voids the authorization with the same checkout attempt key; if the void itself fails, the failure is logged and no further action is taken, because the gateway is a stub and holds no real funds (§5.6.3).

5.  Only after a successful commit does the service dispatch the ORDER_CONFIRMATION email through the Notification Component (§5.8), so that no email is ever sent for an order that was rolled back.

![Diagram](../images/icd-checkout-order-service/media/image7.png)

# 5. Detailed Interface Specifications

## 5.1 External Interface: Client ↔ Checkout/Order Service (via API Gateway)

All endpoints in this section are exposed to the client through the API Gateway (SDD §4.5.1), which forwards /api/checkout/\* and /api/orders/\* requests to the Checkout/Order Service container's /checkout/\* and /orders/\* (dropping the /api prefix); /internal/\* paths are never routed. In development the service can also be reached directly on its own port (SDD §2.3). TLS 1.2+ is terminated by the Gateway itself (SDD §4.5.1); the Gateway serves HTTPS when TLS_CERT_PATH and TLS_KEY_PATH are set and otherwise plain HTTP, which is for development only (the integration environment's Gateway URL is http://localhost:8080). All requests and responses use Content-Type: application/json, per SRS §3.1.4. Every endpoint resolves the acting customer and cart using the scheme defined in §4.1, and every checkout endpoint is subject to the step-sequencing rules of §4.2.

### 5.1.1 Base Paths and Conventions

| **Attribute** | **Value** |
|----|----|
| Base Paths | /checkout (checkout wizard, CHK-EXT-01 – CHK-EXT-05); /orders (order history and tracking, CHK-EXT-06 – CHK-EXT-08) |
| Protocol | HTTPS, TLS 1.2 or higher (SRS §3.1.4) |
| Content-Type | application/json (request and response) |
| Character Encoding | UTF-8 |
| Date/Time Format | ISO-8601, UTC (e.g., 2026-09-22T18:30:00Z) |
| Identifier Format | UUID v4, string representation |
| Monetary Format | Decimal string with two fractional digits, e.g. "4.99", in the store's base currency; the currency field carries its ISO 4217 code |
| Idempotency | Idempotency-Key header (UUID v4) required on CHK-EXT-05; see §9.6 |
| Error Format | See §7 (uniform structured error envelope) |
| Unknown Fields | A request body field not defined by the endpoint's schema is rejected with 400 VALIDATION_ERROR (details.field names it), on every endpoint in this section and on CHK-INT-01 |
| Gateway Timing | Server-Timing: gateway;dur=\<ms\> on responses for which a Payment Gateway call was made (§8) |

**Order of checks.** When a request fails more than one check, the first failing check in this order determines the response: an unparseable JSON body (400 VALIDATION_ERROR, before any endpoint logic); on CHK-EXT-05 only, the Idempotency-Key header (400 VALIDATION_ERROR, so a missing or malformed key is reported even when the credential is also missing or invalid); the credential (401 UNAUTHORIZED); the request body or query parameters (400 VALIDATION_ERROR); on CHK-EXT-05, the idempotency lookup (replay, or 409 IDEMPOTENCY_KEY_REUSED); the acting cart through CART-INT-01 on CHK-EXT-01, CHK-EXT-04, and CHK-EXT-05 (401, 409, 502); the saved address through AUTH-INT-01 on CHK-EXT-01 (403, 502); the checkout session (409 CHECKOUT_STEP_OUT_OF_ORDER, 410 CHECKOUT_SESSION_EXPIRED) and, on CHK-EXT-05, the summaryVersion (409 SUMMARY_STALE); and finally the Payment Gateway call. On CHK-EXT-07 and CHK-EXT-08 the credential (401) is checked before the orderId (403). CHK-INT-01 checks the X-Internal-Key header (401) before it parses the body (§5.9).

### CHK-EXT-01 POST /checkout/address — Submit Shipping Address (Step 1)

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Checkout/Order Service |
| Authentication Required | One of: Authorization Bearer JWT, or X-Cart-Session-Token (see §4.1). savedAddressId requires Authorization. |
| Traces To | FR-3.7, FR-4.1, FR-4.2, FR-4.3, FR-4.4; STP TC-CART-013, TC-CHK-001, TC-CHK-002, TC-CHK-003, TC-CHK-004, TC-CHK-005, TC-CHK-006 |

Collects the shipping address for the acting cart (FR-4.2) and opens, or updates, its checkout session (§4.2). A registered user may either reference a previously saved address by identifier (FR-4.4), which the service resolves through AUTH-INT-01 (§5.4), or supply a new address. A guest must supply a new address and a contact email, which is the recipient of order notifications (FR-4.16) because a guest order has no associated user account; for an authenticated caller contactEmail is ignored (not validated) and the access token's email claim is used instead. Every required field is validated for presence and format with regular-expression checks before the step is accepted; no external address-validation service is used (FR-4.3).

**Request Headers:**

```
Content-Type: application/json
Authorization: Bearer <accessToken>   (authenticated; omit for guest)
X-Cart-Session-Token: <token>         (guest)
```

**Request Body (JSON) — exactly one of savedAddressId or address:**

```json
{
  "savedAddressId": "UUID, conditional, registered users only",
  "address": {
    "line1": "string, required, 1-200 characters",
    "line2": "string, optional, 0-200 characters",
    "city": "string, required, 1-100 characters",
    "region": "string, required, 1-100 characters (state/province)",
    "postalCode": "string, required, at most 20 characters, format validated per country",
    "country": "string, required, ISO 3166-1 alpha-2"
  },
  "contactEmail": "string, required for guest, RFC 5322, at most 254 characters; ignored (not validated) when authenticated"
}
```

Text fields are trimmed before their lengths are checked, and a required field that is empty or only whitespace counts as missing; line2 may be omitted or null. country must be two upper-case letters. postalCode is checked against the destination country's format: US ^\d{5}(-\d{4})?$, CA ^[A-Z]\d[A-Z] ?\d[A-Z]\d$, GB ^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$ (CA and GB case-insensitive), and for any other country ^[A-Za-z0-9][A-Za-z0-9 -]{1,9}$.

**Success Response:**

```json
200 OK
{
  "checkoutId": "UUID",
  "step": "ADDRESS_COMPLETE",
  "nextStep": "PAYMENT",
  "shippingAddress": {
    "line1": "string",
    "line2": "string | null",
    "city": "string",
    "region": "string",
    "postalCode": "string",
    "country": "string"
  },
  "contactEmail": "string",
  "expiresAt": "ISO-8601 datetime"
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | A required address field is missing or malformed; both or neither of savedAddressId and address were supplied; a guest omitted contactEmail or supplied a malformed one; a guest supplied savedAddressId; or the body contains a field not defined above. |
| 401 | UNAUTHORIZED | No credential was supplied; the access token is malformed, invalid, or expired (SDD §5.4); or a guest X-Cart-Session-Token resolves no ACTIVE guest cart (§5.3). |
| 403 | FORBIDDEN | The saved address does not exist or is not owned by the authenticated user (surfaced unchanged from AUTH-INT-01, which does not disclose which). |
| 409 | CART_EMPTY | The acting cart contains no items, or a registered user has no ACTIVE cart (§5.3); checkout cannot begin. |
| 409 | INSUFFICIENT_INVENTORY | The CART-INT-01 availability re-check reports that one or more items can no longer be fulfilled in the requested quantity; details.productIds lists them (§5.3). |
| 502 | DEPENDENCY_UNAVAILABLE | The Auth Service (saved-address lookup) or the Cart Service (cart resolution) could not be reached or returned an unexpected response; no checkout session was created or changed. |

**Side Effects / Internal Interactions:** Creates or updates the checkout_sessions row for the acting cart (step = ADDRESS_COMPLETE) and clears any previously recorded payment selection and summary version (§4.2). Invokes AUTH-INT-01 (§5.4) when savedAddressId is supplied, and reads the acting cart through the Cart Service (CART-INT-01, §5.3) to detect an empty cart. Records the caller's identity on the checkout session (user_id, or for a guest the hash of the session token) so that CHK-EXT-03 can locate it without resolving the cart.

![Diagram](../images/icd-checkout-order-service/media/image10.png)

### CHK-EXT-02 GET /checkout/payment-methods — List Available Payment Methods

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Checkout/Order Service |
| Authentication Required | One of: Authorization Bearer JWT, or X-Cart-Session-Token (see §4.1). Identification only: no cart is resolved and no active cart is required. |
| Traces To | FR-4.5; STP TC-CHK-007, TC-CHK-008 |

Returns the payment methods currently enabled for checkout, from which the customer selects one at step 2 (FR-4.5). The list is configuration-driven through the PAYMENT_METHODS_ENABLED environment variable (SRS §3.5) and tells the client which Payment Gateway client-side SDK flow to use to obtain a payment token.

**Request Headers:**

```
Authorization: Bearer <accessToken>   (authenticated; omit for guest)
X-Cart-Session-Token: <token>         (guest)
```

**Success Response:**

```json
200 OK
{
  "paymentMethods": [
    {
      "method": "CARD",
      "displayName": "Credit or debit card",
      "tokenization": "GATEWAY_CLIENT_SDK"
    },
    {
      "method": "DIGITAL_WALLET",
      "displayName": "Digital wallet",
      "tokenization": "GATEWAY_CLIENT_SDK"
    }
  ]
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 401 | UNAUTHORIZED | No credential was supplied, or the access token is malformed, invalid, or expired (SDD §5.4). |

**Side Effects / Internal Interactions:** None. Does not invoke CART-INT-01, require an active cart, or require or alter a checkout session.

### CHK-EXT-03 POST /checkout/payment-method — Select Payment Method (Step 2)

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Checkout/Order Service |
| Authentication Required | One of: Authorization Bearer JWT, or X-Cart-Session-Token (see §4.1). Identification only: no cart is resolved and no active cart is required. |
| Traces To | FR-4.1, FR-4.5, FR-4.6; STP TC-CHK-001, TC-CHK-002, TC-CHK-003, TC-CHK-007, TC-CHK-008, TC-CHK-009, TC-SEC-004 |

Records the customer's selected payment method against the checkout session. The client first collects payment details directly into the Payment Gateway's client-side SDK, which returns an opaque, single-use payment token; only that token is sent to FreshCart, so that full payment card data never passes through or is stored by the system (SRS §2.5, §3.6.3). The service asks the Payment Integration Adapter to describe the token (§5.6) and retains only the display attributes (card brand and last four digits) needed for the order summary, as SRS §3.6.3 permits; no other card data, including the expiry date, is persisted. No funds are reserved at this step; authorization occurs only at confirmation (§4.3). The credential identifies the caller only (§4.1): the service does not invoke CART-INT-01, and locates the caller's open checkout session from the identity recorded on it by CHK-EXT-01.

**Request Headers:**

```
Content-Type: application/json
Authorization: Bearer <accessToken>   (authenticated; omit for guest)
X-Cart-Session-Token: <token>         (guest)
```

**Request Body (JSON):**

```json
{
  "method": "string, required, one of the values returned by CHK-EXT-02",
  "paymentToken": "string, required, opaque single-use token from the gateway SDK"
}
```

**Success Response:**

```json
200 OK
{
  "checkoutId": "UUID",
  "step": "PAYMENT_COMPLETE",
  "nextStep": "REVIEW",
  "paymentMethod": {
    "method": "CARD",
    "brand": "VISA",
    "last4": "4242"
  },
  "expiresAt": "ISO-8601 datetime"
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | A required field is missing, method is not an enabled value, or the body contains any other field, including raw card fields (e.g., cardNumber, pan, cvv), which are rejected and never logged. |
| 401 | UNAUTHORIZED | No credential was supplied, or the access token is malformed, invalid, or expired (SDD §5.4). |
| 409 | CHECKOUT_STEP_OUT_OF_ORDER | The caller has no open checkout session, or the address step has not been completed for it. |
| 410 | CHECKOUT_SESSION_EXPIRED | The checkout session has exceeded its lifetime (§4.2). |
| 422 | PAYMENT_TOKEN_INVALID | The Payment Gateway reports the token as unknown, expired, or already used. |
| 502 | PAYMENT_GATEWAY_UNAVAILABLE | The Payment Gateway could not be reached to describe the token, or its circuit breaker is open. |
| 504 | PAYMENT_GATEWAY_TIMEOUT | The Payment Gateway did not respond to describeToken within PAYMENT_GATEWAY_TIMEOUT_MS (§5.6.2). |

**Side Effects / Internal Interactions:** Updates checkout_sessions (step = PAYMENT_COMPLETE, payment method, token reference, display attributes) and clears any previously issued summary version. Invokes the Payment Integration Adapter's describeToken operation (§5.6); every response produced after that call, success or error (200, 422, 502, 504), carries Server-Timing: gateway;dur=\<ms\> (§8).

![Diagram](../images/icd-checkout-order-service/media/image3.png)

### CHK-EXT-04 GET /checkout/summary — Retrieve Order Summary for Review (Step 3)

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Checkout/Order Service |
| Authentication Required | One of: Authorization Bearer JWT, or X-Cart-Session-Token (see §4.1) |
| Traces To | FR-4.1, FR-4.9; STP TC-CHK-001, TC-CHK-002, TC-CHK-003, TC-CHK-014 |

Returns the complete order summary the customer must review before submission (FR-4.9): itemized products, quantities, unit prices, line totals, subtotal, tax, shipping fee, and final total, together with the selected shipping address and a masked description of the selected payment method. Unit prices are the cart items' price snapshots (Cart Service ICD Table 6-2), read through the Cart Service (§5.3); tax and shipping are computed by the Checkout/Order Service from the shipping address and cart contents under business rules that are outside the scope of the SRS and this ICD. Arithmetic follows Table 6-7. The response carries a summaryVersion that fingerprints everything shown, which the client must echo on confirmation.

**Request Headers:**

```
Authorization: Bearer <accessToken>   (authenticated; omit for guest)
X-Cart-Session-Token: <token>         (guest)
```

**Success Response:**

```json
200 OK
{
  "checkoutId": "UUID",
  "step": "REVIEWED",
  "summaryVersion": "string, opaque",
  "items": [
    {
      "productId": "UUID",
      "name": "string",
      "quantity": 2,
      "unitPrice": "4.99",
      "lineTotal": "9.98"
    }
  ],
  "subtotal": "9.98",
  "tax": "0.80",
  "shippingFee": "5.00",
  "total": "15.78",
  "currency": "USD",
  "shippingAddress": {
    "line1": "string",
    "line2": "string | null",
    "city": "string",
    "region": "string",
    "postalCode": "string",
    "country": "string"
  },
  "paymentMethod": { "method": "CARD", "brand": "VISA", "last4": "4242" },
  "expiresAt": "ISO-8601 datetime"
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 401 | UNAUTHORIZED | No credential was supplied; the access token is malformed, invalid, or expired (SDD §5.4); or a guest X-Cart-Session-Token resolves no ACTIVE guest cart (§5.3). |
| 409 | CHECKOUT_STEP_OUT_OF_ORDER | The caller has no open checkout session for the acting cart (details.requiredStep ADDRESS), or the payment step has not been completed for it (details.requiredStep PAYMENT). |
| 409 | CART_EMPTY | All items were removed from the cart after checkout began, or a registered user has no ACTIVE cart (§5.3). |
| 409 | INSUFFICIENT_INVENTORY | The CART-INT-01 availability re-check reports that one or more items can no longer be fulfilled in the requested quantity; details.productIds lists them (§5.3). |
| 410 | CHECKOUT_SESSION_EXPIRED | The checkout session has exceeded its lifetime (§4.2). |
| 502 | DEPENDENCY_UNAVAILABLE | The Cart Service could not be reached or returned an unexpected response; the request made no change. |

**Side Effects / Internal Interactions:** Sets checkout_sessions.step = REVIEWED and stores the computed summary_version. Reads the cart through the Cart Service (§5.3) without locking. Does not reserve inventory or funds.

### CHK-EXT-05 POST /checkout/confirm — Confirm and Place Order

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Checkout/Order Service |
| Authentication Required | One of: Authorization Bearer JWT, or X-Cart-Session-Token (see §4.1) |
| Traces To | FR-1.19, FR-3.7, FR-3.8, FR-3.9, FR-3.10, FR-3.11, FR-4.7, FR-4.8, FR-4.10, FR-4.11, FR-4.12, FR-4.13, FR-4.16; STP TC-ACC-031, TC-CART-013, TC-CART-014, TC-CART-015, TC-CART-016, TC-CART-017, TC-CHK-010, TC-CHK-011, TC-CHK-012, TC-CHK-013, TC-CHK-015, TC-CHK-016, TC-CHK-017, TC-CHK-018, TC-CHK-019, TC-CHK-020, TC-CHK-024, TC-INT-001, TC-INT-002, TC-DB-002, TC-DB-004, TC-PERF-003, TC-REL-002 |

Places the order the customer has just reviewed. The service verifies that the checkout session is in the REVIEWED step and that the supplied summaryVersion still matches the current cart, address, payment selection, tax, and shipping, after the Cart Service has re-validated availability (FR-3.9). It then executes the sequence of §4.3: it authorizes payment through the Payment Gateway before any order data is committed (FR-4.7) and then, in one transaction, decrements inventory (FR-4.13), creates the persistent order record with a unique identifier (FR-4.10, FR-4.11), records the payment, and converts and clears the cart (FR-3.10, FR-3.11); after commit it queues the confirmation email (FR-4.16). The 201 response is the order confirmation presented to the user (FR-4.12). For a guest checkout (FR-3.7) the response also carries the optional account-creation offer that FR-3.8 calls for; if the guest accepts, the client calls AUTH-EXT-01 (Auth Service ICD) directly. Associating a guest order with a subsequently created account is not required by the SRS and is not specified by this ICD.

**Request Headers:**

```
Content-Type: application/json
Authorization: Bearer <accessToken>   (authenticated; omit for guest)
X-Cart-Session-Token: <token>         (guest)
Idempotency-Key: <UUID v4>            (required; see §9.6)
```

**Request Body (JSON):**

```json
{
  "summaryVersion": "string, required, value returned by the most recent CHK-EXT-04"
}
```

**Success Response:**

```
201 Created
Location: /orders/{orderId}          (registered users only)
Server-Timing: gateway;dur=<ms>      (§8; absent on an idempotent replay)
{
  "orderId": "UUID",
  "status": "PLACED",
  "createdAt": "ISO-8601 datetime",
  "items": [
    {
      "productId": "UUID",
      "name": "string",
      "quantity": 2,
      "unitPrice": "4.99",
      "lineTotal": "9.98"
    }
  ],
  "subtotal": "9.98",
  "tax": "0.80",
  "shippingFee": "5.00",
  "total": "15.78",
  "currency": "USD",
  "shippingAddress": {
    "line1": "string",
    "line2": "string | null",
    "city": "string",
    "region": "string",
    "postalCode": "string",
    "country": "string"
  },
  "payment": {
    "method": "CARD", "brand": "VISA", "last4": "4242", "status": "AUTHORIZED"
  },
  "confirmationEmailQueued": true,
  "accountCreationOffer": { "offered": true, "email": "string" }
}
accountCreationOffer is present for a guest checkout only; null otherwise.
```

Only a successful 201 response is stored against the Idempotency-Key. A repeated request carrying the same Idempotency-Key, request body, and identity within the key's 24-hour retention period replays the stored status and body (201 Created and the original confirmation) with the additional header Idempotent-Replayed: true and performs no further processing. Failed attempts are not stored, so a retry after any non-2xx response is processed afresh (§9.6).

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | The Idempotency-Key header or summaryVersion is missing or malformed, or the body contains a field other than summaryVersion. The Idempotency-Key header is checked before the credential (§5.1.1, Order of checks). |
| 401 | UNAUTHORIZED | No credential was supplied; the access token is malformed, invalid, or expired (SDD §5.4); or a guest X-Cart-Session-Token resolves no ACTIVE guest cart (§5.3). |
| 402 | PAYMENT_DECLINED | The Payment Gateway declined the authorization. details.declineCategory is one of INSUFFICIENT_FUNDS, CARD_EXPIRED, DO_NOT_HONOR, or OTHER; no gateway-internal text is disclosed. |
| 409 | CART_EMPTY | The acting cart has no items, or a registered user has no ACTIVE cart (§5.3); raised by CART-INT-01 before authorization. |
| 409 | CHECKOUT_STEP_OUT_OF_ORDER | The checkout session is not in the REVIEWED step. |
| 409 | SUMMARY_STALE | The cart, address, payment selection, tax, or shipping changed after the summary was issued; the client must call CHK-EXT-04 again. |
| 409 | INSUFFICIENT_INVENTORY | One or more items can no longer be fulfilled in the requested quantity; details.productIds lists them. Raised by the CART-INT-01 re-check before authorization, or by the inventory decrement inside the transaction (the authorization is then voided). |
| 409 | CART_ALREADY_CONVERTED | The cart was already converted by a concurrent or prior confirmation under a different Idempotency-Key. |
| 409 | IDEMPOTENCY_KEY_REUSED | The Idempotency-Key was previously used with a different request body or identity. |
| 410 | CHECKOUT_SESSION_EXPIRED | The checkout session has exceeded its lifetime (§4.2). |
| 422 | PAYMENT_TOKEN_INVALID | The Payment Gateway reports the payment token as unknown, expired, or already used at authorization; no transaction was opened (§5.6.3). |
| 502 | PAYMENT_GATEWAY_UNAVAILABLE | The Payment Gateway could not be reached or its circuit breaker is open. |
| 502 | DEPENDENCY_UNAVAILABLE | The Cart Service could not be reached to read and re-validate the cart, or returned an unexpected response; no payment was authorized and nothing was written. |
| 504 | PAYMENT_GATEWAY_TIMEOUT | The Payment Gateway did not respond within PAYMENT_GATEWAY_TIMEOUT_MS. |

For every non-2xx response, no order, order item, payment, or address snapshot exists and inventory is unchanged: either the failure occurred before the §4.3 transaction opened, or that transaction was rolled back. The cart remains ACTIVE and intact (NFR §3.6.1; STP TC-INT-002, TC-REL-002), any authorization already obtained (or possibly obtained, after a timeout) is voided (§5.6.3), and no idempotency record is stored.

**Side Effects / Internal Interactions:** Reads the cart through CART-INT-01 (§5.3) and invokes the Payment Integration Adapter authorize operation (§5.6) before any transaction opens, then executes the §4.3 transaction, which includes the inventory decrement (§5.5) and the cart clearing (CART-INT-02, §5.3). After commit, dispatches ORDER_CONFIRMATION through the Notification Component (§5.8) to orders.contact_email. Every response produced after the authorize call, success or error (including a 409 or 500 from a rolled-back transaction), carries Server-Timing: gateway;dur=\<ms\>, summed over the authorize call and any void (§8); a replayed response and a failure before authorization carry none.

![Diagram](../images/icd-checkout-order-service/media/image8.png)

### CHK-EXT-06 GET /orders — List Order History

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Checkout/Order Service |
| Authentication Required | Yes (bearer access token; registered users only, see §4.1) |
| Traces To | FR-1.20; STP TC-ACC-032, TC-SEC-006, TC-SEC-007 |

Returns a paginated list of every order placed by the authenticated user (FR-1.20), newest first (ties broken by orderId, descending). itemCount is the total quantity across the order's lines. Only orders whose user_id equals the token's sub claim are ever returned; guest orders, which have a null user_id, never appear. totalPages is ceil(totalItems / pageSize), and 0 when totalItems is 0; a page beyond totalPages is not an error and returns 200 OK with an empty orders array.

**Request Headers:**

```
Authorization: Bearer <accessToken>
```

**Query Parameters:**

```
page       integer, optional, >= 1, default 1
pageSize   integer, optional, 1-50, default 20
status     string, optional, one of the Table 6-6 values
```

**Success Response:**

```json
200 OK
{
  "orders": [
    {
      "orderId": "UUID",
      "status": "SHIPPED",
      "total": "15.78",
      "currency": "USD",
      "itemCount": 2,
      "createdAt": "ISO-8601 datetime"
    }
  ],
  "page": 1,
  "pageSize": 20,
  "totalItems": 37,
  "totalPages": 2
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | A query parameter is out of range or not a recognized value. |
| 401 | UNAUTHORIZED | The access token is missing, malformed, invalid, or expired (SDD §5.4). |

**Side Effects / Internal Interactions:** None.

### CHK-EXT-07 GET /orders/{orderId} — Retrieve Order Detail

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Checkout/Order Service |
| Authentication Required | Yes (bearer access token; registered users only, see §4.1) |
| Traces To | FR-1.21; STP TC-ACC-033, TC-SEC-006, TC-SEC-007 |

Returns the full detail of one past order (FR-1.21): its items with immutable unit prices (SRS §3.4; STP TC-DB-004), monetary totals, shipping address snapshot, masked payment description, current status, and status history. Ownership is enforced per §9.3.

**Request Headers:**

```
Authorization: Bearer <accessToken>
```

**Success Response:**

```json
200 OK
{
  "orderId": "UUID",
  "status": "SHIPPED",
  "createdAt": "ISO-8601 datetime",
  "items": [ { "productId": "UUID", "name": "string", "quantity": 2,
               "unitPrice": "4.99", "lineTotal": "9.98" } ],
  "subtotal": "9.98",
  "tax": "0.80",
  "shippingFee": "5.00",
  "total": "15.78",
  "currency": "USD",
  "shippingAddress": {
    "line1": "string",
    "line2": "string | null",
    "city": "string",
    "region": "string",
    "postalCode": "string",
    "country": "string"
  },
  "payment": {
    "method": "CARD", "brand": "VISA", "last4": "4242", "status": "AUTHORIZED"
  },
  "statusHistory": [
    { "status": "PLACED", "changedAt": "ISO-8601 datetime" },
    { "status": "PROCESSING", "changedAt": "ISO-8601 datetime" },
    { "status": "SHIPPED", "changedAt": "ISO-8601 datetime" }
  ]
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 401 | UNAUTHORIZED | The access token is missing, malformed, invalid, or expired (SDD §5.4). |
| 403 | FORBIDDEN | No order with the given identifier is owned by the authenticated user. Returned uniformly whether the orderId is malformed, the order does not exist, or it belongs to another user (§9.3). |

**Side Effects / Internal Interactions:** None.

![Diagram](../images/icd-checkout-order-service/media/image4.png)

### CHK-EXT-08 GET /orders/{orderId}/status — Retrieve Order Status

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Checkout/Order Service |
| Authentication Required | Yes (bearer access token; registered users only, see §4.1) |
| Traces To | FR-4.14, FR-4.15; STP TC-CHK-023, TC-SEC-006, TC-SEC-007 |

Returns only the current lifecycle status of an order (FR-4.14) for display on the registered user's account dashboard (FR-4.15). It is a lightweight alternative to CHK-EXT-07 intended for polling. Ownership is enforced per §9.3.

**Request Headers:**

```
Authorization: Bearer <accessToken>
```

**Success Response:**

```json
200 OK
{
  "orderId": "UUID",
  "status": "PLACED | PROCESSING | SHIPPED | DELIVERED | CANCELLED",
  "statusUpdatedAt": "ISO-8601 datetime"
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 401 | UNAUTHORIZED | The access token is missing, malformed, invalid, or expired (SDD §5.4). |
| 403 | FORBIDDEN | No order with the given identifier is owned by the authenticated user; returned uniformly whether the orderId is malformed, the order does not exist, or it belongs to another user (§9.3). |

**Side Effects / Internal Interactions:** None.

## 5.2 Internal Interface: Checkout/Order Service ↔ PostgreSQL Database

The Checkout/Order Service owns the "checkout" schema within the shared, Dockerized PostgreSQL server (SRS §3.4, §3.5; SDD §2.3, §3.2, §3.3): the orders, order_items, and payments tables, the order_shipping_addresses snapshot table, and the supporting tables listed below. No other service reads or writes this schema; other services obtain order data through the interfaces of §5.1 and §5.9. The connection is made over TCP using a standard PostgreSQL client library (e.g., node-postgres / pg), with the connection string supplied via the CHECKOUT_DB_URL environment variable, never hard-coded (SRS §3.5); the connection's search_path is set to the checkout schema. The schema and all its tables are created and evolved only by the service's own versioned up/down migration scripts, whose applied versions are tracked in checkout.schema_migrations; the database-level initialization script creates extensions only and no checkout objects. References within the checkout schema are enforced foreign keys; references to entities owned by other services (users, products, carts) are logical references not enforced by the database (SDD §3.3).

| **Table** | **Key Columns** | **Purpose / Notes** |
|----|----|----|
| orders | id (PK, UUID), user_id (logical reference to auth users.id, nullable), shipping_address_id (FK → order_shipping_addresses.id), contact_email, status, subtotal, tax, shipping_fee, total, currency\*, created_at, updated_at\* | One row per placed order (FR-4.10, FR-4.11). user_id is null for a guest-checkout order (FR-3.7). contact_email is the recipient of every order email: the access token's email claim for a registered customer, or the guest's contact email. status follows Table 6-6. |
| order_items | id (PK, UUID), order_id (FK → orders.id), position\*, product_id (logical reference to search products.id), product_name\*, quantity, unit_price, line_total\* | position (unique per order) keeps the cart's line order; line_total is quantity × unit_price (Table 6-7). unit_price and product_name are copied from the cart line (cart_items.unit_price_snapshot and cart_items.product_name_snapshot, exposed by CART-INT-01 as unitPriceSnapshot and name) at confirmation and are immutable thereafter (SRS §3.4; STP TC-DB-004). product_id existence is confirmed by the guarded inventory decrement in the same transaction (§5.5). |
| payments | id (PK, UUID), order_id (FK → orders.id), gateway_reference, method, status, amount, card_brand\*, card_last4\*, created_at\* | Correlates to the external gateway transaction. card_brand and card_last4 are the only card data persisted; no full card number, CVV, expiry date, or payment token is stored (SRS §3.6.3). status follows Table 6-5. |
| order_shipping_addresses\* | id (PK, UUID), line1, line2, city, region, postal_code, country, source_address_id (nullable), created_at | Immutable point-in-time copy of the shipping address, written once at confirmation and referenced by orders.shipping_address_id (SDD §3.3). Owned and written only by the Checkout/Order Service; never written to the Auth Service's addresses table, whose user_id is NOT NULL (Auth Service ICD Table 5-5). source_address_id records, for information only, the saved address it was copied from (logical reference, not a foreign key). Later edits to or deletion of a saved address (AUTH-EXT-12, AUTH-EXT-13) cannot alter or orphan a placed order. |
| checkout_sessions\* | id (PK, UUID), cart_id (logical reference to cart carts.id), user_id (nullable), session_token_hash (nullable), step, shipping_address (JSON), source_address_id (nullable), contact_email, payment_method, payment_token_ref, card_brand, card_last4, summary_version, expires_at, created_at, updated_at | Backs §4.2 step sequencing. At most one non-terminal row per cart_id (partial unique index on cart_id where step is not CONFIRMED or EXPIRED). user_id (registered) or session_token_hash (SHA-256 of a guest's X-Cart-Session-Token) records the identity that opened the session at CHK-EXT-01, so that CHK-EXT-03 can locate the session without resolving the cart (§4.1), and CHK-EXT-04 and CHK-EXT-05 find the session for the acting cart by the same identity; exactly one of the two is set. session_token_hash is the same SHA-256 the Cart Service stores (Cart Service ICD §4); the raw token is never stored. source_address_id (UUID, nullable; added by the service's second migration) is the saved address (auth addresses.id) a registered user chose at CHK-EXT-01 (FR-4.4), kept until confirmation and then copied into order_shipping_addresses.source_address_id; it is a logical reference for information only (no foreign key) and is null for an address entered at checkout. card_brand and card_last4 are the only card data held. payment_token_ref is set to null on confirmation or expiry. |
| order_status_history\* | id (PK, UUID), order_id (FK → orders.id), from_status, to_status, reason, changed_at | Append-only audit of every lifecycle transition (FR-4.14); backs statusHistory in CHK-EXT-07. |
| idempotency_keys\* | key (PK, UUID), identity_ref, request_hash, response_status, response_body (JSON), created_at, expires_at | Backs CHK-EXT-05 replay semantics (§9.6). A row is written only for a successful confirmation, inside the §4.3 transaction, so response_status is always 201 and response_body is the original confirmation; failed attempts are not stored. Rows expire after 24 hours. |

*\* Supporting element not enumerated in the SRS §3.4 minimum data model (see §1.6).*

The confirmation transaction of §4.3 runs at the READ COMMITTED isolation level with explicit row locks: the carts row is locked first, then products rows in ascending product_id order, which gives every concurrent confirmation the same lock order and prevents deadlocks. The Checkout/Order Service writes outside its own schema in two transactions (SDD §3.3): this confirmation transaction locks and clears the originating cart in the cart schema (CART-INT-02) and decrements products.inventory_count in the search schema (§5.5), and the cancellation transaction of CHK-INT-01 restores products.inventory_count (§5.5). These cross-schema statements are schema-qualified (cart.carts, cart.cart_items, search.products). All services connect to the database with the same role. Parameterized queries are used exclusively for all access (§9.4). Schema changes are applied only through the service's versioned migration scripts (SRS §3.6.4; STP TC-MAINT-002).

## 5.3 Consumed Interface: Checkout/Order Service → Cart Service (Order Conversion)

The Checkout/Order Service is a consumer, not the owner, of this interface; its operations are defined in Cart Service ICD §5.4. CART-INT-01 (resolve the acting cart from the forwarded credential, retrieve its contents, and re-validate availability) is an internal-route call made before payment authorization, outside any database transaction. CART-INT-02 (clear cart) has no HTTP route: it is the pair of statements the Checkout/Order Service executes on the cart schema inside its order-placement transaction, a direct cross-schema write (SDD §3.3), so that cart clearing commits or rolls back with the order (SRS §3.4).

| **Attribute** | **Value** |
|----|----|
| Owning ICD | FreshCart Cart Service ICD, §5.4, interfaces CART-INT-01 and CART-INT-02 |
| Invocation | CART-INT-01: GET /internal/carts/current with the X-Internal-Key header, forwarding the client's Authorization and/or X-Cart-Session-Token headers; the response's cartId is recorded in the checkout session. CART-INT-02: inside the §4.3 transaction, SELECT … FOR UPDATE on the cart.carts row, then UPDATE cart.carts SET status = 'CONVERTED' WHERE id = :cartId AND status = 'ACTIVE' (zero rows updated → CART_ALREADY_CONVERTED) and DELETE FROM cart.cart_items WHERE cart_id = :cartId. |
| Authentication | CART-INT-01: X-Internal-Key header plus the forwarded customer credential (§9.5). CART-INT-02: executed on the Checkout/Order Service's own database connection inside the §4.3 transaction (Cart Service ICD §5.2). |
| Invoked By | CART-INT-01: CHK-EXT-01 (empty-cart check), CHK-EXT-04 (summary), and CHK-EXT-05 (before authorization), each outside any database transaction; CHK-EXT-02 and CHK-EXT-03 do not invoke it (§4.1). CART-INT-02: CHK-EXT-05, inside the §4.3 transaction. |
| Response Fields Consumed | cartId, status, items\[\].id, items\[\].productId, items\[\].name (from cart_items.product_name_snapshot), items\[\].quantity, items\[\].unitPriceSnapshot, items\[\].lineTotal, subtotal |
| Failure Handling | CART-INT-01: no ACTIVE cart (404 CART_NOT_FOUND) → 401 UNAUTHORIZED for a guest token or 409 CART_EMPTY for a registered user; no items → 409 CART_EMPTY; inventory short (409 INSUFFICIENT_INVENTORY) → 409 INSUFFICIENT_INVENTORY with the same details.productIds; 401 (the forwarded access token was rejected) → 401 UNAUTHORIZED; Cart Service unreachable, no answer within 5 seconds, or any other non-OK response → 502 DEPENDENCY_UNAVAILABLE. CART-INT-02: zero rows updated → rollback, void, 409 CART_ALREADY_CONVERTED; any error rolls back the whole transaction, so no order exists without a cleared cart and no cart is cleared without an order. |

Because the carts row is locked for the duration of the transaction, two concurrent confirmations of the same cart are serialized: the second observes status CONVERTED and fails with 409 CART_ALREADY_CONVERTED, or, if it carries the same Idempotency-Key, receives the replayed result of the first (§9.6).

## 5.4 Consumed Interface: Checkout/Order Service → Auth Service

The Checkout/Order Service relates to three capabilities owned by the Auth Service and specified in the Auth Service ICD; it invokes the first two, and none is re-specified here.

| **Capability** | **Owning ICD Reference** | **Use by Checkout/Order Service** | **Failure Handling** |
|----|----|----|----|
| Saved-address retrieval | Auth Service ICD §4.5, AUTH-INT-01 | Invoked as GET /internal/auth/addresses/{addressId} with the X-Internal-Key header and the customer's forwarded access token, by CHK-EXT-01 when savedAddressId is supplied (FR-4.4). The returned fields are copied into the checkout session and, at confirmation, into order_shipping_addresses (§5.2). | 403 FORBIDDEN (returned whether the address does not exist or belongs to another user) is surfaced unchanged; Auth Service unreachable or any other non-OK response → 502 DEPENDENCY_UNAVAILABLE. |
| JWT verification | Auth Service ICD §4.3, Tables 5-1 and 5-2 | The shared JWT Verification Middleware verifies signature (RS256 only, JWT_PUBLIC_KEY), exp (required), iss = "freshcart-auth-service", and token_type = "access" on every request to §5.1 that carries an Authorization header, and exposes sub for ownership checks (§9.3) and email, which is copied into orders.contact_email at confirmation (§5.8). | Any verification failure — missing (where required), malformed, bad signature, wrong issuer or type, expired, or no email claim — → 401 UNAUTHORIZED (SDD §5.4). |
| Guest account creation (FR-3.8) | Auth Service ICD §4.1, AUTH-EXT-01 | Not invoked by the Checkout/Order Service. CHK-EXT-05 returns accountCreationOffer; the client calls AUTH-EXT-01 directly if the guest accepts. | Not applicable. |

## 5.5 Cross-Schema Write: Checkout/Order Service → Product Search Service (Inventory Decrement and Restore)

FR-3.3 bounds cart quantities by available inventory when items are added or adjusted, and FR-3.9 re-checks availability before checkout, but inventory can still change before the order commits. To prevent overselling, the order-placement transaction (§4.3) decrements products.inventory_count for every order line (FR-4.13). Per SDD §3.3 this is done by writing the Product Search Service's products table directly inside the transaction rather than through an HTTP interface; the PCAT-INT-02 proposal of v1.0 is withdrawn. The write is also documented in Product Search Service ICD §4.5.

| **Attribute** | **Value** |
|----|----|
| Interface Type | Direct write within the §4.3 transaction (decrement) and the CHK-INT-01 cancellation transaction (restore); no HTTP interface (SDD §3.3) |
| Invocation | Executed by the Checkout/Order Service inside its own §4.3 transaction, after the carts row is locked |
| Semantics | Decrement, for each line in ascending productId order: UPDATE products SET inventory_count = inventory_count − quantity WHERE id = productId AND inventory_count ≥ quantity. If any update affects zero rows, the operation raises INSUFFICIENT_INVENTORY listing the affected productIds, and the caller rolls back. Restore, on cancellation (CHK-INT-01), for each order line in ascending productId order: UPDATE products SET inventory_count = inventory_count + quantity WHERE id = productId, in the same transaction that records the CANCELLED status. |
| Compensation | A rolled-back confirmation needs no compensation because the decrement is undone by the rollback. Inventory for a cancelled order is restored by the cancellation transaction described under Semantics. |
| Authentication | Not applicable (database-level); executed on the Checkout/Order Service's own database connection |
| Traces To | FR-3.3, FR-3.9, FR-4.13, FR-4.17, SRS §3.4, §3.6.1; STP TC-CART-005, TC-CART-006, TC-CART-015, TC-CHK-019, TC-CHK-020, TC-CHK-022, TC-DB-002, TC-REL-002 |

## 5.6 External Interface: Payment Integration Adapter → Payment Gateway

The Payment Integration Adapter is a sub-component encapsulated within the Checkout/Order Service (SDD §2.2, §4.5.3). It translates the internal Payment.authorize() and Payment.void() operations of the SDD domain model (SDD §3.1, §4.4), together with the supporting describeToken operation required by §5.1, into the external Payment Gateway's API (SRS §3.1.3). In this release the gateway is a stub behind this adapter that simulates tokenizing, authorizing, and voiding payments (SRS §2.5, §3.1.3; SDD §4.5.3). This section therefore fixes the adapter's internal contract and the behavioral constraints on the external call, so that a real gateway can later be swapped in with configuration and adapter changes only.

### 5.6.1 Adapter Operations

| **Operation** | **Input** | **Output** | **Invoked By** |
|----|----|----|----|
| describeToken | paymentToken | { valid, brand, last4 } | CHK-EXT-03 |
| authorize | checkoutAttemptKey, amount, currency, paymentToken | { approved: Boolean, gatewayReference, declineCategory } | CHK-EXT-05, before the §4.3 transaction opens |
| void | checkoutAttemptKey or orderId, gatewayReference (if known) | Boolean | CHK-INT-01 on transition to CANCELLED; CHK-EXT-05 after a gateway timeout or a failed order transaction |

describeToken returns the card brand and last four digits only (no expiry date). A decline is a normal authorize result (approved = false with a declineCategory), and a void the gateway does not accept returns false; the adapter raises an error only for TIMEOUT, UNAVAILABLE (including an open circuit breaker), and PAYMENT_TOKEN_INVALID (§5.6.3). The checkoutAttemptKey is the SHA-256 of the checkout session identifier concatenated with the client's Idempotency-Key.

### 5.6.2 External Call Constraints

| **Attribute** | **Value** |
|----|----|
| Protocol | HTTPS, TLS 1.2 or higher (SRS §3.1.3) |
| Credentials | Gateway API credentials supplied via PAYMENT_GATEWAY\_\* environment variables, never hard-coded (SRS §3.5) |
| Timeout | PAYMENT_GATEWAY_TIMEOUT_MS, default 10,000 ms per call (describeToken, authorize, and void); bounds how long CHK-EXT-05 waits for authorization. No database transaction is open during the call (SDD §3.4, step 1). |
| Circuit Breaker | Applies to every adapter call, including void. Opens after 5 failures or timeouts within a 60-second window; while open, calls fail immediately with PAYMENT_GATEWAY_UNAVAILABLE; half-opens after 30 seconds. All thresholds configurable through PAYMENT_GATEWAY_CB_FAILURES (default 5), PAYMENT_GATEWAY_CB_WINDOW_MS (default 60,000), and PAYMENT_GATEWAY_CB_OPEN_MS (default 30,000) (SDD §4.4; NFR §3.6.1). |
| Idempotency | The checkout attempt key is sent as the gateway idempotency key on authorize and on any void of that authorization made by CHK-EXT-05; orderId is used on a void once an order exists (CHK-INT-01). A retried call therefore cannot create a second authorization (SDD §3.4). |
| Data Minimization | Only the payment token, amount, currency, checkout attempt key or order identifier, and gateway reference are exchanged. Raw card data never transits the adapter (SRS §3.6.3; STP TC-SEC-004). |
| Traces To | FR-4.5, FR-4.6, FR-4.7, FR-4.8, SRS §3.1.3, §3.6.1, §3.6.3; STP TC-CHK-007, TC-CHK-008, TC-CHK-009, TC-CHK-010, TC-CHK-011, TC-CHK-012, TC-CHK-013, TC-INT-001, TC-INT-002, TC-SEC-004 |

### 5.6.3 Outcome Mapping

| **Gateway Outcome** | **Adapter Result** | **Effect on CHK-EXT-05** |
|----|----|----|
| Approved | approved = true, gatewayReference | §4.3 transaction opens; on commit, Payment row AUTHORIZED and 201 Created |
| Declined | approved = false, declineCategory | No transaction opened; 402 PAYMENT_DECLINED |
| Invalid or reused token | error PAYMENT_TOKEN_INVALID | No transaction opened; 422 PAYMENT_TOKEN_INVALID |
| No response within timeout | error TIMEOUT | No transaction opened; void keyed by the checkout attempt key; 504 PAYMENT_GATEWAY_TIMEOUT |
| Connection failure, gateway 5xx, or circuit open | error UNAVAILABLE | No transaction opened; 502 PAYMENT_GATEWAY_UNAVAILABLE |
| Approved, but the §4.3 transaction then fails | approved = true, gatewayReference | Transaction rolled back; void keyed by the checkout attempt key; 409 (e.g., INSUFFICIENT_INVENTORY, CART_ALREADY_CONVERTED) or 500 by cause |

A timeout is inherently ambiguous: the gateway may have approved an authorization whose response was lost. The void keyed by the checkout attempt key releases any such authorization, and the same void is issued when the order transaction fails after a successful authorization (SDD §3.4, step 3). If a void call itself fails, the failure is logged and no further action is taken: the gateway is a stub in this release, so no real funds are held.

## 5.7 Withdrawn: Address Validation Service

This interface is withdrawn in v1.1. SRS FR-4.3 and SDD §4.4 require shipping-address fields to be validated with local format (regular-expression) checks only, with no external address-validation service. CHK-EXT-01 performs those checks itself; the addressValidation field and the ADDRESS_UNDELIVERABLE error are removed, and the STP address-validation test cases are retired; local validation is verified by STP TC-CHK-005. The section number is kept so that existing cross-references remain stable.

## 5.8 Internal Interface: Checkout/Order Service → Notification Component

The Notification Component is a shared, asynchronous dispatcher (SDD §4.5.4) invoked by the Checkout/Order Service to send order emails through the external Email Delivery Service (SRS §3.1.3). The call is fire-and-forget with retry and is always made after the invoking transaction has committed, so that an email outage cannot block or fail an order (NFR §3.6.1; STP TC-INT-004) and no email is sent for a rolled-back order.

**Internal Call Contract: Notification.send(payload)**

```json
{
  "to": "string, recipient email address",
  "template": "ORDER_CONFIRMATION | ORDER_STATUS_CHANGED",
  "data": {
    "orderId": "UUID",
    "status": "string",
    "previousStatus": "string | null",
    "items": [ { "name": "string", "quantity": 2, "lineTotal": "9.98" } ],
    "total": "15.78",
    "currency": "USD"
  }
}
```

| **Trigger** | **Template** | **Invoking Interface** | **Traces To** |
|----|----|----|----|
| Order committed | ORDER_CONFIRMATION | CHK-EXT-05 (POST /checkout/confirm) | FR-4.16 |
| Order status transition | ORDER_STATUS_CHANGED | CHK-INT-01 (updateStatus) | FR-4.14, FR-4.16 |

The recipient is always orders.contact_email, which holds the access token's email claim for a registered customer (copied at confirmation) or the contact email a guest supplied at CHK-EXT-01. The Checkout/Order Service therefore never reads the Auth Service's users table, and status-change emails sent by CHK-INT-01, which has no customer token, still reach the customer. This interface does not return a synchronous result; delivery failures are logged and retried by the Notification Component and never surface as a Checkout/Order Service error. The confirmationEmailQueued field of CHK-EXT-05 indicates only that dispatch was queued.

## 5.9 Internal Interface: Order Status Update (Administrative / Fulfilment)

FR-4.14 requires the system to track and expose an order's status through its lifecycle, and FR-4.17 requires support staff to be able to cancel an order before it ships, but SRS §2.3 places the administrative tooling that drives fulfilment outside the scope of the SRS. The Checkout/Order Service therefore exposes status transitions as an internal route, corresponding to Order.updateStatus() in the SDD domain model (SDD §3.1, §4.4), which that tooling (and the STP test harness) invokes. Like every /internal route, it is never routed by the API Gateway and cannot be reached by customers.

### CHK-INT-01 POST /internal/orders/{orderId}/status — Apply Order Status Transition (Internal)

| **Attribute** | **Value** |
|----|----|
| Direction | Administrative / Fulfilment Tooling → Checkout/Order Service |
| Authentication Required | Yes (X-Internal-Key header only; no customer credential is forwarded or required; see §9.5). Not exposed through the API Gateway. How the administrative tooling authenticates its human operators is out of scope (SRS §2.3). |
| Traces To | FR-4.14, FR-4.16, FR-4.17; STP TC-CHK-021, TC-CHK-022, TC-CHK-024, TC-CHK-025, TC-INT-008 |

Validates the requested transition against Table 6-6 and applies it. A transition to CANCELLED first voids the authorization through the Payment Integration Adapter, outside any database transaction, and then, in one short transaction, records the status change, sets payments.status to VOIDED, and restores inventory (§5.5); as at order placement (§4.3), no gateway call is made while rows are locked. If the void fails, nothing changes. No other transition has a payment effect, because the gateway is a stub and no payment is captured in this release. After commit, ORDER_STATUS_CHANGED is dispatched to the customer (§5.8).

**Input:**

```json
{
  "newStatus": "PROCESSING | SHIPPED | DELIVERED | CANCELLED, required",
  "reason": "string, optional, 0-500 characters, recorded in order_status_history"
}
```

**Success Response:**

```json
200 OK
{
  "orderId": "UUID",
  "status": "PROCESSING",
  "previousStatus": "PLACED",
  "updatedAt": "ISO-8601 datetime"
}
```

**Error Responses:**

| **HTTP Status and Error Code** | **Condition** |
|----|----|
| 400 VALIDATION_ERROR | orderId is not a well-formed UUID; newStatus is missing or is not one of PROCESSING, SHIPPED, DELIVERED, or CANCELLED (any other value, including PLACED, is rejected here); reason is not a string of at most 500 characters (null is accepted as absent); or the body contains any other field. |
| 401 UNAUTHORIZED | The X-Internal-Key header is missing or wrong (message "A valid X-Internal-Key header is required."). Checked before anything else, including parsing the body. |
| 404 ORDER_NOT_FOUND | No order with the given identifier exists. |
| 409 INVALID_STATUS_TRANSITION | The transition from the current status to newStatus is not permitted by Table 6-6; details.currentStatus and details.newStatus name the two statuses. The check is made before any void and repeated after the orders row is locked. |
| 502 PAYMENT_GATEWAY_UNAVAILABLE | The gateway could not be reached to void the authorization on a transition to CANCELLED, its circuit breaker is open, or it did not accept the void (void returned false); nothing is changed. |
| 504 PAYMENT_GATEWAY_TIMEOUT | The void on a transition to CANCELLED did not complete within PAYMENT_GATEWAY_TIMEOUT_MS; nothing is changed. |

**Side Effects / Internal Interactions:** On cancellation, first invokes the Payment Integration Adapter void operation (§5.6). Then, in one transaction, locks the orders row, updates orders.status and orders.updated_at, appends an order_status_history row, and, on cancellation, sets payments.status to VOIDED and restores inventory (§5.5). Dispatches ORDER_STATUS_CHANGED after commit (§5.8). A transition to CANCELLED, which calls the gateway, returns Server-Timing: gateway;dur=\<ms\> on every response produced after the void call (200, 502, 504, or a 409 from the re-check under the lock) (§8); other transitions make no gateway call and carry no Server-Timing header.

**Known limitation (cancellation racing another transition).** Because the void is made before the transaction opens (so that no gateway call is made while the orders row is locked), a concurrent transition can win the order lock between the void and the transaction. For example, if a cancellation of a PROCESSING order races a transition to SHIPPED and the SHIPPED transition commits first, the cancellation's re-check under the lock returns 409 INVALID_STATUS_TRANSITION and changes nothing in the database, but the authorization has already been voided at the gateway: the order is SHIPPED with its payment still recorded as AUTHORIZED while the gateway holds no authorization. This is acceptable in this release because the Payment Gateway is a stub that holds no funds and nothing is captured. A real gateway would require the order's payment to be re-authorized or the discrepancy to be found and resolved by reconciliation.

![Diagram](../images/icd-checkout-order-service/media/image1.png)

# 6. Data Element Definitions

## 6.1 Checkout Session Representation (Table 6-1)

Returned, in the portions relevant to each step, by CHK-EXT-01, CHK-EXT-03, and CHK-EXT-04.

| **Field** | **Type** | **Constraints / Notes** |
|----|----|----|
| checkoutId | UUID | Checkout session identifier; informational only (no endpoint accepts it as input). |
| step | enum | ADDRESS_COMPLETE, PAYMENT_COMPLETE, REVIEWED, CONFIRMED, or EXPIRED (§4.2). |
| nextStep | enum | PAYMENT, REVIEW, or CONFIRM; the step the client should present next. |
| shippingAddress | object | line1, line2 (nullable), city, region, postalCode, country (ISO 3166-1 alpha-2). |
| contactEmail | string | Guest notification address; for a registered user, the account email. |
| paymentMethod | object | method, brand, last4. Never contains a card number, CVV, expiry date, or the payment token. |
| summaryVersion | string, opaque | Issued by CHK-EXT-04; required by CHK-EXT-05. |
| expiresAt | datetime (ISO-8601, UTC) | Time after which the session returns 410 CHECKOUT_SESSION_EXPIRED. |

## 6.2 Order Representation (Table 6-2)

Returned by CHK-EXT-05 and CHK-EXT-07; CHK-EXT-06 returns the summary subset shown there.

| **Field** | **Type** | **Constraints / Notes** |
|----|----|----|
| orderId | UUID | Unique order identifier (FR-4.11). |
| status | enum | See Table 6-6. |
| createdAt | datetime (ISO-8601, UTC) | Commit time of the confirmation transaction. |
| items\[\] | array | productId (UUID), name (string, captured at confirmation), quantity (integer ≥ 1), unitPrice (decimal string), lineTotal (decimal string). |
| subtotal, tax, shippingFee, total | decimal string | Computed per Table 6-7. |
| currency | string | ISO 4217 code of the store's base currency. |
| shippingAddress | object | The immutable address snapshot from order_shipping_addresses (§5.2). |
| payment | object | method, brand, last4, status (Table 6-5). |
| statusHistory\[\] | array | status, changedAt. CHK-EXT-07 only. |
| confirmationEmailQueued | boolean | CHK-EXT-05 only. |
| accountCreationOffer | object \| null | CHK-EXT-05 only; { offered: true, email } for a guest (FR-3.8), null for a registered user. |

## 6.3 Order Entity (Table 6-3)

| **Field** | **Type** | **Constraints / Notes** |
|----|----|----|
| id | UUID | Primary key. |
| user_id | UUID, nullable (logical reference) | Logical reference to the Auth Service's users.id (not FK-enforced, SDD §3.3); null for a guest-checkout order (FR-3.7). |
| shipping_address_id | UUID (FK) | References order_shipping_addresses.id (enforced FK within the checkout schema, §5.2). |
| contact_email | string | Required; RFC 5322. The access token's email claim for a registered customer, or the guest's contact email. Recipient of every order email (§5.8). |
| status | enum | Table 6-6; PLACED at creation. |
| subtotal, tax, shipping_fee, total | numeric(12,2) | Immutable after creation; total = subtotal + tax + shipping_fee. |
| currency\* | char(3) | ISO 4217. |
| created_at, updated_at\* | datetime (ISO-8601, UTC) | created_at immutable; updated_at set on every status transition. |

## 6.4 Order Item Entity (Table 6-4)

| **Field** | **Type** | **Constraints / Notes** |
|----|----|----|
| id | UUID | Primary key. |
| order_id | UUID (FK) | References orders.id. |
| product_id | UUID (logical reference) | Logical reference to the Product Search Service's products.id; not FK-enforced (SDD §3.3). Existence is confirmed by the guarded inventory decrement (§5.5). |
| product_name\* | string | Copied from the cart line's name (cart_items.product_name_snapshot) at confirmation; immutable thereafter. |
| quantity | integer | ≥ 1; copied from the cart item. |
| unit_price | numeric(12,2) | Copied from cart_items.unit_price_snapshot at confirmation; immutable thereafter and unaffected by later catalog price changes (SRS §3.4; STP TC-DB-004). |
| position\* | integer | The line's position in the order (0-based, unique per order), preserving the cart's line order. |
| line_total\* | numeric(12,2) | quantity × unit_price (Table 6-7); immutable. |

## 6.5 Payment Entity (Table 6-5)

| **Field** | **Type** | **Constraints / Notes** |
|----|----|----|
| id | UUID | Primary key. |
| order_id | UUID (FK) | References orders.id. SDD §3.1 permits one or more payments per order; this release creates exactly one per order. |
| gateway_reference | string | The gateway's transaction identifier for the authorization. |
| method | enum | A value returned by CHK-EXT-02 (e.g., CARD, DIGITAL_WALLET). |
| status | enum | AUTHORIZED (set at confirmation) or VOIDED (set on transition to CANCELLED). No capture is performed in this release. Declined attempts are rolled back and not persisted. |
| amount | numeric(12,2) | Equal to orders.total. |
| card_brand\*, card_last4\* | string, nullable | Display attributes only and the only card data persisted; the full card number, CVV, and expiry date are never stored (SRS §3.6.3). |

## 6.6 Order Status Lifecycle (Table 6-6)

The status enumeration and permitted transitions realize FR-4.14, FR-4.17, and the SDD §4.4 lifecycle (placed → processing → shipped → delivered, with a cancelled terminal branch). Values are transmitted in upper case.

| **Status** | **Meaning** | **Permitted Next Status** | **Payment Effect** |
|----|----|----|----|
| PLACED | Order committed by CHK-EXT-05; payment authorized. | PROCESSING, CANCELLED | — |
| PROCESSING | Order is being picked and packed. | SHIPPED, CANCELLED | — |
| SHIPPED | Order has left the fulfilment location. | DELIVERED | — |
| DELIVERED | Order received by the customer. Terminal. | None | — |
| CANCELLED | Order cancelled before shipment. Terminal. | None | Void on entry; inventory restored (§5.5) |

![Diagram](../images/icd-checkout-order-service/media/image2.png)

## 6.7 Monetary Computation Rules (Table 6-7)

| **Quantity** | **Rule** |
|----|----|
| lineTotal | quantity × unitPrice, rounded half-up to 2 decimal places |
| subtotal | Sum of all lineTotal values |
| tax | Computed from the shipping address and items under configured tax rules (out of scope), rounded half-up to 2 decimal places |
| shippingFee | Computed from the shipping address and cart contents under configured shipping rules (out of scope) |
| total | subtotal + tax + shippingFee; equal to the amount authorized and to payments.amount |

# 7. Common Error Response Format and Error Code Catalog

Per SDD §5.4 and NFR §3.6.1, every Checkout/Order Service interface returns errors using the following structured envelope. Internal implementation details (stack traces, raw database error text, raw gateway responses) are never included in the details object.

```json
{
  "error": {
    "code": "STRING_ERROR_CODE",
    "message": "Human-readable description",
    "details": {}
  }
}
```

In addition to the conditions listed in each endpoint's error table, 500 INTERNAL_ERROR (unexpected server-side failure) and 503 SERVICE_UNAVAILABLE (database unreachable; no change was made and the request may be retried) apply to every endpoint in §5.1 and §5.9, and 429 RATE_LIMITED applies to every public endpoint routed through the API Gateway (§5.1). The Gateway keeps one fixed-window request budget per source IP address, shared across all routed public endpoints of all services (RATE_LIMIT_MAX requests, default 100, per RATE_LIMIT_WINDOW_MS, default 60,000 ms); a request over the budget receives 429 RATE_LIMITED with a Retry-After header (seconds), and every routed response carries RateLimit-Limit, RateLimit-Remaining, and RateLimit-Reset. CHK-INT-01 is never routed by the Gateway and never returns 429. A request body that is not valid JSON returns 400 VALIDATION_ERROR ("The request body could not be parsed as JSON.") on every endpoint that accepts a body.

## 7.1 Error Code Catalog (Table 7-1)

| **HTTP Status** | **Error Code** | **Meaning** |
|----|----|----|
| 400 | VALIDATION_ERROR | A request field, header, path, or query parameter failed format, type, range, or mutual-exclusion validation. |
| 401 | UNAUTHORIZED | The access token is missing (where required), malformed, invalid, or expired, with no finer distinction (SDD §5.4); no credential was supplied to a checkout endpoint; a guest session token resolves no ACTIVE guest cart (CHK-EXT-01, CHK-EXT-04, CHK-EXT-05); or the X-Internal-Key header is missing or wrong (CHK-INT-01). |
| 402 | PAYMENT_DECLINED | The Payment Gateway declined the authorization. |
| 403 | FORBIDDEN | The referenced saved address or order does not exist or is not owned by the authenticated user (IDOR control); returned uniformly in both cases, and for a malformed orderId (§9.3, SDD §5.4). |
| 404 | ORDER_NOT_FOUND | CHK-INT-01 only: no order with the given identifier exists. (Customer-facing order endpoints return 403 FORBIDDEN instead, §9.3.) |
| 409 | CART_EMPTY | The acting cart has no items. |
| 409 | CHECKOUT_STEP_OUT_OF_ORDER | A checkout step was attempted before its prerequisite step (§4.2). |
| 409 | SUMMARY_STALE | The supplied summaryVersion no longer matches the current checkout state. |
| 409 | INSUFFICIENT_INVENTORY | One or more items cannot be fulfilled in the requested quantity, as reported by the CART-INT-01 re-check or by the inventory decrement at confirmation. |
| 409 | CART_ALREADY_CONVERTED | The cart has already been converted into an order. |
| 409 | IDEMPOTENCY_KEY_REUSED | An Idempotency-Key was reused with a different request or identity. |
| 409 | INVALID_STATUS_TRANSITION | CHK-INT-01 only: the requested status change is not permitted by Table 6-6. |
| 410 | CHECKOUT_SESSION_EXPIRED | The checkout session has exceeded its lifetime. |
| 422 | PAYMENT_TOKEN_INVALID | The payment token is unknown, expired, or already used. |
| 429 | RATE_LIMITED | The source IP address has exceeded its request budget, one budget shared across all public endpoints routed through the API Gateway (general API Gateway control, §7). |
| 500 | INTERNAL_ERROR | An unexpected server-side failure occurred; no implementation detail is disclosed. |
| 502 | PAYMENT_GATEWAY_UNAVAILABLE | The Payment Gateway could not be reached or its circuit breaker is open. |
| 502 | DEPENDENCY_UNAVAILABLE | The Cart Service or Auth Service could not be reached; the request made no change. |
| 503 | SERVICE_UNAVAILABLE | The database is temporarily unreachable; the request made no change and may be retried (STP TC-INT-006). |
| 504 | PAYMENT_GATEWAY_TIMEOUT | The Payment Gateway did not respond within the configured timeout. |

CHK-INT-01 is an internal route, so its errors use the same envelope and HTTP statuses as the client-facing endpoints.

# 8. Performance and Reliability Interface Considerations

SRS §3.3 assigns a quantitative server-side processing target to checkout submission specifically; because it is expressed at the level of client-observable interface behavior, it is restated here as a binding constraint on CHK-EXT-05.

| **Constraint** | **Applies To** | **Target** | **Traces To** |
|----|----|----|----|
| Checkout submission latency | CHK-EXT-05 | Server-side processing completes within 2 seconds under nominal load, excluding external Payment Gateway processing time. The adapter records gateway elapsed time per request so that it can be subtracted when measuring. | SRS §3.3; STP TC-PERF-003 |
| Transaction hold time | CHK-EXT-05 | No external call is made while the §4.3 transaction is open, so row locks on carts and products are held only for local processing; a slow gateway cannot block other checkouts containing the same items (SDD §3.4). | SRS §3.3, §3.4; SDD §3.4 |
| Availability | CHK-EXT-01 – CHK-EXT-05 | Checkout is a core function counted against the 99.5% monthly uptime target. | SRS §3.6.2; STP TC-AVAIL-001 |

The SRS sets no latency target for CHK-EXT-01 through CHK-EXT-04 or for the order-history endpoints; none is imposed by this ICD.

**Gateway timing header.** Every Payment Gateway call is timed and logged, and the elapsed time is returned to the client in the response header Server-Timing: gateway;dur=\<ms\> (milliseconds with one decimal place, summed over all gateway calls made while handling the request), so that gateway processing time can be subtracted when measuring the 2-second target (STP TC-PERF-003). The header is present on any response for which at least one gateway call was made, whether the call succeeded or failed, and absent otherwise: on CHK-EXT-03 once describeToken has been called; on CHK-EXT-05 once authorize has been called (including the void after a timeout or a rolled-back transaction), but not on an idempotent replay or a failure before authorization; and on CHK-INT-01 only for a transition to CANCELLED, once the void has been called. The API Gateway passes the header back to the client.

## 8.1 Reliability and Graceful Degradation

Per NFR §3.6.1, a failure of any dependency must not leave an order, payment, cart, or inventory record in a partial or inconsistent state:

- **Payment Gateway.** Declines, timeouts, and unavailability during CHK-EXT-05 occur before the §4.3 transaction opens, so nothing is written; they return 402, 504, or 502 respectively and leave the cart and checkout session intact for retry (STP TC-INT-002, TC-REL-002). A timed-out authorization is voided (§5.6.3). The circuit breaker (§5.6.2) prevents a failing gateway from consuming request capacity.

- **Cart and Auth Services.** If either cannot be reached, the affected request returns 502 DEPENDENCY_UNAVAILABLE and makes no change; at confirmation this happens before payment is authorized (§4.3).

- **Email Delivery Service.** Notifications are dispatched after commit, asynchronously, with retry; an outage never fails or delays an order (§5.8; STP TC-INT-004).

- **Database.** A transient connectivity loss returns 503 SERVICE_UNAVAILABLE with no partial writes; the connection pool reconnects without restart (STP TC-INT-006).

- **Client retries.** Because CHK-EXT-05 is idempotent under its Idempotency-Key (§9.6), a client that loses the response to a successful confirmation can safely retry and will receive the original order rather than a duplicate order or duplicate authorization.

# 9. Security Considerations

## 9.1 Transport Security

The client-facing interfaces in §5.1 require HTTPS with TLS 1.2 or higher, terminated at the API Gateway; plaintext client connections are rejected there (SRS §3.6.3; STP TC-SEC-003). The Gateway serves HTTPS (minimum TLS 1.2) when TLS_CERT_PATH and TLS_KEY_PATH are set; without them it serves plain HTTP, which is permitted for development only. The internal routes in §5.3 (CART-INT-01) and §5.4 (AUTH-INT-01) use plain HTTP on the internal container network (SDD §5.3). The external call in §5.6 uses HTTPS once a real payment gateway replaces the stub.

## 9.2 Payment Data Handling

Full payment card numbers and card security codes never reach FreshCart: they are entered into the Payment Gateway's client-side SDK, which returns a single-use payment token (§5.1, CHK-EXT-03). CHK-EXT-03 rejects any request containing raw card fields without logging the payload. The payment token is held in checkout_sessions only until confirmation or expiry and is never returned in any response, persisted in payments, or written to logs; only card brand and last four digits are retained for display (in checkout_sessions and payments), and no expiry date is held (SRS §2.5, §3.6.3; STP TC-SEC-004).

## 9.3 Order Ownership and IDOR Controls

Checkout endpoints (CHK-EXT-01 – CHK-EXT-05) accept no cart or order identifier; the acting cart is always implicit in the caller's credential (§4.1), so a caller cannot check out another customer's cart. Order endpoints (CHK-EXT-07, CHK-EXT-08) accept an orderId and enforce ownership by comparing orders.user_id to the JWT's sub claim before any data is returned. Per SDD §5.4, a malformed orderId, an order that does not exist, and an order owned by another user all return the same 403 FORBIDDEN response, so the endpoint cannot be used to discover the existence of other customers' orders. Guest orders (user_id null) are never returned by any §5.1 endpoint. Unauthenticated requests to CHK-EXT-06 – CHK-EXT-08 are rejected with 401 and no data (SRS §3.6.3; STP TC-SEC-006, TC-SEC-007).

Note: saved addresses resolved through AUTH-INT-01 follow the same rule. The Auth Service returns 403 FORBIDDEN whether the address does not exist or belongs to another user (Auth Service ICD §7.2), and this ICD surfaces that response unchanged.

## 9.4 Input Validation and Injection Mitigation

All request bodies, headers, path parameters, and query parameters accepted by §5.1 are validated server-side against the schemas defined there before use, and parameterized queries are used exclusively for all database access (§5.2), mitigating SQL injection per SRS §3.6.3 and STP TC-SEC-005. Free-text values echoed into order emails (names, address lines) are encoded for the output context to mitigate cross-site scripting in HTML email clients.

## 9.5 Internal Trust Boundary

The Checkout/Order Service's calls to the Cart Service (CART-INT-01) and the Auth Service (AUTH-INT-01) use internal routes over the internal container network that are not exposed through the API Gateway. Each call carries the shared X-Internal-Key header (INTERNAL_API_KEY) and, because the receiver resolves and enforces ownership, forwards the customer's own credential (the access token and/or, for a guest, the X-Cart-Session-Token), which the receiving service verifies itself (Auth Service ICD §4.3; SDD §4.5.2). Client requests are verified at the Checkout/Order Service's own boundary (§5.4), and ownership is checked (§9.3), before any internal call is made. The direct writes to the cart and search schemas (CART-INT-02 and §5.5) run on the service's own database connection inside its transactions. CHK-INT-01 is likewise an internal route: it requires the X-Internal-Key header only (no customer credential, since its callers act for no customer), rejects a missing or wrong key with 401 UNAUTHORIZED, and is never routed by the API Gateway (STP TC-INT-008).

## 9.6 Replay and Double-Submission Protection

CHK-EXT-05 requires an Idempotency-Key header. Only a successful confirmation is stored: its 201 status and response body are written to idempotency_keys, together with a hash of the request body and the caller identity, inside the §4.3 transaction. Any repeat within 24 hours with the same key, body, and identity replays the stored status and body with the header Idempotent-Replayed: true and performs no further processing; any repeat with a different body or identity returns 409 IDEMPOTENCY_KEY_REUSED. Failed attempts are not stored, so a retry after a non-2xx response is processed as a new attempt. Independently of the key, the row lock on the cart (§4.3) and the cart's CONVERTED status (§5.3) guarantee that one cart can back at most one order, and the gateway idempotency key (§5.6.2) guarantees at most one authorization per checkout attempt.

# 10. Requirements Traceability Matrix

This matrix maps every interface defined in Sections 4 and 5, and the interface-level constraints of Sections 8 and 9, to its governing SRS functional requirement(s) and the corresponding STP test case(s), to be maintained as a living artifact through implementation and test execution.

| **Interface ID** | **Endpoint / Component** | **Traces to FR(s)** | **STP Test Case ID(s)** |
|----|----|----|----|
| CHK-EXT-01 | POST /checkout/address | FR-3.7, FR-4.1 – FR-4.4 | TC-CART-013, TC-CHK-001, TC-CHK-002, TC-CHK-003, TC-CHK-004, TC-CHK-005, TC-CHK-006 |
| CHK-EXT-02 | GET /checkout/payment-methods | FR-4.5 | TC-CHK-007, TC-CHK-008 |
| CHK-EXT-03 | POST /checkout/payment-method | FR-4.1, FR-4.5, FR-4.6 | TC-CHK-001, TC-CHK-002, TC-CHK-003, TC-CHK-007, TC-CHK-008, TC-CHK-009, TC-SEC-004 |
| CHK-EXT-04 | GET /checkout/summary | FR-4.1, FR-4.9 | TC-CHK-001, TC-CHK-002, TC-CHK-003, TC-CHK-014 |
| CHK-EXT-05 | POST /checkout/confirm | FR-1.19, FR-3.7 – FR-3.11, FR-4.7, FR-4.8, FR-4.10, FR-4.11, FR-4.12, FR-4.13, FR-4.16 | TC-ACC-031, TC-CART-013, TC-CART-014, TC-CART-015, TC-CART-016, TC-CART-017, TC-CHK-010, TC-CHK-011, TC-CHK-012, TC-CHK-013, TC-CHK-015, TC-CHK-016, TC-CHK-017, TC-CHK-018, TC-CHK-019, TC-CHK-020, TC-CHK-024, TC-INT-001, TC-INT-002, TC-DB-002, TC-DB-004, TC-PERF-003, TC-REL-002 |
| CHK-EXT-06 | GET /orders | FR-1.20 | TC-ACC-032, TC-SEC-006, TC-SEC-007 |
| CHK-EXT-07 | GET /orders/{orderId} | FR-1.21 | TC-ACC-033, TC-SEC-006, TC-SEC-007 |
| CHK-EXT-08 | GET /orders/{orderId}/status | FR-4.14, FR-4.15 | TC-CHK-023, TC-SEC-006, TC-SEC-007 |
| §4.3 | Order Confirmation Transaction Boundary | FR-3.9 – FR-3.11, FR-4.7, FR-4.8, FR-4.13, SRS §3.4, §3.6.1 | TC-CART-015, TC-CART-016, TC-CART-017, TC-CHK-010, TC-CHK-011, TC-CHK-012, TC-CHK-013, TC-CHK-019, TC-CHK-020, TC-DB-002, TC-REL-002 |
| §5.2 | Checkout/Order Service ↔ PostgreSQL | SRS §3.4 | TC-INT-006, TC-DB-001, TC-DB-002, TC-DB-004, TC-MAINT-002 |
| §5.3 | Checkout/Order Service → Cart Service (CART-INT-01, CART-INT-02) | FR-3.9, FR-3.10, FR-3.11 | TC-CART-015, TC-CART-016, TC-CART-017, TC-DB-002 |
| §5.4 | Checkout/Order Service → Auth Service (AUTH-INT-01, JWT) | FR-4.4, SRS §3.6.3 | TC-CHK-006, TC-INT-005, TC-SEC-001 |
| §5.5 | Checkout/Order Service → Product Search Service (inventory decrement and restore, direct write) | FR-3.3, FR-4.13, FR-4.17, SRS §3.4 | TC-CART-005, TC-CART-006, TC-CHK-019, TC-CHK-020, TC-CHK-022, TC-DB-002, TC-REL-002 |
| §5.6 | Payment Integration Adapter → Payment Gateway | FR-4.5, FR-4.6, FR-4.7, FR-4.8, SRS §3.1.3 | TC-CHK-007, TC-CHK-008, TC-CHK-009, TC-CHK-010, TC-CHK-011, TC-CHK-012, TC-CHK-013, TC-INT-001, TC-INT-002, TC-SEC-004 |
| §5.7 | Address Validation Service (withdrawn) | FR-4.3 (local validation only) | TC-CHK-005 |
| §5.8 | Checkout/Order Service → Notification Component | FR-4.16 | TC-CHK-024, TC-CHK-025, TC-INT-003, TC-INT-004 |
| CHK-INT-01 | POST /internal/orders/{orderId}/status | FR-4.14, FR-4.16, FR-4.17 | TC-CHK-021, TC-CHK-022, TC-CHK-024, TC-CHK-025, TC-INT-008 |
| §8 | Performance / Availability | SRS §3.3, §3.6.2 | TC-PERF-003, TC-AVAIL-001 |
| §8.1 | Reliability / Graceful Degradation | SRS §3.6.1 | TC-INT-002, TC-INT-004, TC-INT-006, TC-REL-001, TC-REL-002 |
| §9.2 | Payment Data Handling | SRS §3.6.3 | TC-SEC-004 |
| §9.3 | Order Ownership / IDOR Controls | SRS §3.6.3 | TC-SEC-006, TC-SEC-007 |
| §9.4 | Input Validation / Injection Mitigation | SRS §3.6.3 | TC-SEC-005 |

# 11. Approval

This Interface Control Document requires review and approval by the following stakeholders prior to implementation of any interface described herein.

| **Role**                             | **Name** | **Signature** | **Date** |
|--------------------------------------|----------|---------------|----------|
| Software Architect                   |          |               |          |
| Checkout/Order Service Lead Engineer |          |               |          |
| Cart Service Lead Engineer           |          |               |          |
| Auth Service Lead Engineer           |          |               |          |
| Product Search Service Lead Engineer |          |               |          |
| Database Administrator               |          |               |          |
| QA / Test Lead                       |          |               |          |
| Security Lead                        |          |               |          |
