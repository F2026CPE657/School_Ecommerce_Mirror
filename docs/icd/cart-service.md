**Interface Control Document**

for

**FreshCart Cart Service**

*Cart Retrieval, Item Management, Guest/Authenticated Persistence, and Checkout Handoff Interfaces*

Prepared in conformance with IEEE Std 1016-2009 interface-design conventions

Traceable to: FreshCart SRS v1.2, FreshCart SDD v1.2, and FreshCart STP v1.1

Version 1.2 \| Document Status: Draft \| Date: October 11, 2026

# Document Control

| **Version** | **Date** | **Author** | **Description of Change** |
|----|----|----|----|
| 1.0 | 2026-09-20 | Quality Assurance / Architecture Team | Initial draft, derived from FreshCart SRS v1.0, SDD v1.0, and STP v1.0. |
| 1.1 | 2026-10-11 | Quality Assurance / Architecture Team | Aligned with SRS v1.1 and SDD v1.1: guest-cart merge rule defined (§4.1); X-Cart-Session-Token used for both request and response; uniform 403 FORBIDDEN for missing or non-owned items (ITEM_NOT_FOUND retired); CART-INT-01 re-validates availability (FR-3.8); CART-INT-02 redefined as the cross-schema write inside the Checkout order-placement transaction and no longer described as idempotent; "web client" wording; FR references and RTM corrected. |
| 1.2 | 2026-10-11 | Quality Assurance / Architecture Team | Renumbered to SRS v1.2, in which compound functional requirements were split into single requirements and FR-1.14 was removed (cart persistence is now FR-3.5 only). FR references, Traces To rows, and the RTM updated accordingly. STP test case references updated to STP v1.1 numbering. |
| 1.2 (amended) | 2026-10-26 | Development Team | Credentials optional on every client endpoint (none, bearer, session token, or both → merge; §4, CART-EXT-01..04); guest cart persists until GUEST_CART_TTL_SECONDS (default 86,400 s) of inactivity (§4, Table 6-3); carts stores session_token_hash (SHA-256) and expires_at (§4, §5.2, Table 6-3); CART-EXT-02 (201), CART-EXT-03 (200) and CART-EXT-04 (200, no longer 204) return the full Cart representation incl. optional merge (§5.1, Table 6-1, §8); CART-EXT-03 adds 404 PRODUCT_NOT_FOUND and its example includes name; 401 UNAUTHORIZED for any invalid or expired access token on every endpoint (SDD §5.4); malformed itemId → uniform 403 FORBIDDEN (CART-EXT-03/04, Table 7-1, §9.2, §9.3); 500/503/429 applicability sentence (§7); cart schema created by the service's own versioned migrations (§5.2); PCAT-INT-01 call is X-Internal-Key only (§5.3); gateway routing described as built (§5.1). CART-INT-01 409 also covers lines whose product left the catalog (treated as zero inventory). Stage E: §4 states the sliding guest-cart TTL as implemented (every resolving request, incl. CART-INT-01, resets expires_at; EXPIRED set when a lapsed token is next presented; GUEST_CART_TTL_SECONDS validated at startup) and when a cart/token is created (CART-EXT-01/03/04 at resolution, so even on a failed request; CART-EXT-02 only with its first line); §4.1 merge edge cases (product in both carts or guest-only with inventory 0 or gone from the catalog: line removed/not added and listed in adjustedProductIds, in guest line order; concurrent-merge lock; commit point: CART-EXT-02's merge is rolled back with a rejected add and retried on the next request, other endpoints commit it first); Gateway as built (http://localhost:8080, TLS only with TLS_CERT_PATH/TLS_KEY_PATH; forwarded/passed-back headers; one per-source-IP rate-limit budget across all routed public endpoints with Retry-After/RateLimit-* headers; 502 after 30 s, 400 over 1 MB; CORS exposes X-Cart-Session-Token) (§4, §5.1, §7, §9.1, §9.4); error tables give details shapes (field, productId, available) and the invalid-JSON 400; CART-INT-01 401 messages, 404 cases, merge in example, empty cart = 200, merge creates the target cart, 502 for a merge; §5.2 columns/constraints (updated_at, unique session_token_hash, one ACTIVE cart per user); §5.3 fields consumed (availability removed), 2 s timeout, 404 handling per caller; Table 7-1 CART_ALREADY_CONVERTED is Checkout-facing only. |

## Table of Contents

- [1. Introduction](#1-introduction)
  - [1.1 Purpose](#11-purpose)
  - [1.2 Scope](#12-scope)
  - [1.3 Definitions, Acronyms, and Abbreviations](#13-definitions-acronyms-and-abbreviations)
  - [1.4 References](#14-references)
  - [1.5 Document Overview](#15-document-overview)
- [2. Interface Overview](#2-interface-overview)
- [3. Interfacing Entities](#3-interfacing-entities)
- [4. Cart Identification and Trust Model](#4-cart-identification-and-trust-model)
  - [4.1 Guest Cart Merge at Login](#41-guest-cart-merge-at-login)
- [5. Detailed Interface Specifications](#5-detailed-interface-specifications)
  - [5.1 External Interface: Client ↔ Cart Service (via API Gateway)](#51-external-interface-client-cart-service-via-api-gateway)
    - [5.1.1 Base Path and Conventions](#511-base-path-and-conventions)
  - [5.2 Internal Interface: Cart Service ↔ PostgreSQL Database](#52-internal-interface-cart-service-postgresql-database)
  - [5.3 Consumed Interface: Cart Service → Product Search Service](#53-consumed-interface-cart-service-product-search-service)
  - [5.4 Internal Interface: Checkout/Order Service ↔ Cart Service (Order Conversion)](#54-internal-interface-checkoutorder-service-cart-service-order-conversion)
- [6. Data Element Definitions](#6-data-element-definitions)
  - [6.1 Cart Representation (Table 6-1)](#61-cart-representation-table-6-1)
  - [6.2 Cart Item Entity (Table 6-2)](#62-cart-item-entity-table-6-2)
  - [6.3 Cart Entity (Table 6-3)](#63-cart-entity-table-6-3)
- [7. Common Error Response Format and Error Code Catalog](#7-common-error-response-format-and-error-code-catalog)
  - [7.1 Error Code Catalog (Table 7-1)](#71-error-code-catalog-table-7-1)
- [8. Performance and Reliability Interface Considerations](#8-performance-and-reliability-interface-considerations)
  - [8.1 Reliability and Graceful Degradation](#81-reliability-and-graceful-degradation)
- [9. Security Considerations](#9-security-considerations)
  - [9.1 Transport Security](#91-transport-security)
  - [9.2 Cart Ownership and IDOR Controls](#92-cart-ownership-and-idor-controls)
  - [9.3 Input Validation and Injection Mitigation](#93-input-validation-and-injection-mitigation)
  - [9.4 Internal Trust Boundary](#94-internal-trust-boundary)
- [10. Requirements Traceability Matrix](#10-requirements-traceability-matrix)
- [11. Approval](#11-approval)

# 1. Introduction

## 1.1 Purpose

This Interface Control Document (ICD) defines, in complete and unambiguous detail, every external and internal interface exposed and consumed by the Cart Service of the FreshCart grocery e-commerce web application. It specifies the request and response contracts, data element formats, protocols, error conditions, and consistency and security controls governing shopping-cart activity in the system — adding, removing, and adjusting items; real-time pricing; persistence for both guest and authenticated users; and the handoff of cart contents to the Checkout/Order Service at the point of purchase — so that client engineers, backend engineers for dependent and upstream microservices (Product Search Service, Checkout/Order Service), database administrators, and quality assurance engineers can implement, integrate with, and verify the Cart Service without ambiguity. This document is written to be traceable, interface by interface, to the functional requirements (FR-x.x) of the FreshCart Software Requirements Specification (SRS), the architectural and component-level design of the FreshCart Software Design Document (SDD), and the test cases of the FreshCart Software Test Plan (STP).

This ICD does not redefine functional scope established in the SRS or architectural decisions established in the SDD; it elaborates the interface-level detail — headers, payload schemas, status codes, and the guest/authenticated identification scheme — that those documents describe at a narrative level but do not fully specify.

## 1.2 Scope

This document covers all interfaces in which the Cart Service is a party, specifically:

- The external client-facing REST interface exposed through the API Gateway, covering cart retrieval, adding an item, adjusting an item's quantity, and removing an item, for both guest and registered users, including the merge of a guest cart into a registered user's cart at login (SRS §3.2.3, FR-3.1 through FR-3.6, FR-3.12).

- The internal data-persistence interface between the Cart Service and its dedicated PostgreSQL schema, running within a Docker container (SRS §3.4, §3.5; SDD §2.3, §3.2).

- The interface the Cart Service consumes on the Product Search Service to validate product existence, snapshot current pricing, and check available inventory (SDD §3.3, §4.3); this interface is owned and fully specified by the FreshCart Product Search Service ICD and is summarized here from the Cart Service's point of view as a consumer.

- The internal, synchronous interface through which the Checkout/Order Service resolves the acting cart from the customer's forwarded credential and retrieves and re-validates its contents before payment authorization (CART-INT-01), and the cross-schema write through which the Checkout/Order Service's order-placement transaction clears the originating cart (CART-INT-02), a direct cross-schema write (FR-3.9 through FR-3.11; SRS §3.4; SDD §3.3, §3.4).

Interfaces owned exclusively by the Auth Service, Product Search Service, or Checkout/Order Service that do not involve the Cart Service are out of scope for this document and are addressed in their own respective ICDs. In particular, the multi-step checkout wizard itself (shipping, payment selection, order confirmation) is specified in the Checkout/Order Service ICD; this document specifies only the Cart Service's role in supplying and clearing cart data for that flow. The visual design of the web client is out of scope, consistent with SRS §3.1.1.

## 1.3 Definitions, Acronyms, and Abbreviations

| **Term** | **Definition** |
|----|----|
| ICD | Interface Control Document |
| SRS | FreshCart Software Requirements Specification, Version 1.2 |
| SDD | FreshCart Software Design Document, Version 1.2 |
| STP | FreshCart Software Test Plan, Version 1.1 |
| Guest Cart | A cart associated with an unauthenticated visitor, identified by a cart session token rather than a user account |
| Cart Session Token | An opaque, high-entropy bearer credential that identifies and grants access to a specific guest cart |
| Price Snapshot | The unit price of a product captured at the moment it is added to a cart, cached on the cart item so that later catalog price changes do not retroactively alter the cart total |
| Guest Cart Merge | The one-time transfer of a guest cart's line items into a registered user's cart when a request carries both a valid access token and the guest's session token (§4.1) |
| FR | Functional Requirement, as identified in the SRS |
| NFR | Non-Functional Requirement, as identified in the SRS |
| TC | Test Case identifier, as defined in the STP |
| UUID | Universally Unique Identifier |
| TLS | Transport Layer Security |

## 1.4 References

- FreshCart Software Requirements Specification (SRS), Version 1.2, October 11, 2026.

- FreshCart Software Design Document (SDD), Version 1.2, conforming to IEEE Std 1016-2009.

- FreshCart Software Test Plan (STP), Version 1.1, conforming to IEEE Std 829-2008, October 11, 2026.

- FreshCart Auth Service ICD, Version 1.2 (JWT issuance/verification scheme referenced in §4).

- FreshCart Product Search Service ICD, Version 1.2 (PCAT-INT-01, the product validation and pricing interface consumed in §5.3).

- IEEE Std 1016-2009, IEEE Standard for Information Technology — Systems Design — Software Design Descriptions.

- RFC 7519, JSON Web Token (JWT), Internet Engineering Task Force.

- Express.js Official Documentation, https://expressjs.com/

- PostgreSQL Official Documentation, https://www.postgresql.org/docs/

- Docker Documentation, https://docs.docker.com/

## 1.5 Document Overview

Section 2 provides an overview of the Cart Service's interface context. Section 3 summarizes all interfacing entities and the direction of each interface. Section 4 defines the guest/authenticated cart identification and trust model that underlies every interface in this document. Section 5 provides the detailed specification of every external, internal, and consumed interface, including request/response schemas and error conditions. Section 6 defines every data element and structure referenced by those interfaces. Section 7 specifies the common error-response format and the complete Cart Service error-code catalog. Section 8 addresses interface-level performance and reliability constraints. Section 9 addresses interface-level security controls. Section 10 provides a requirements traceability matrix linking each interface to its governing FR(s) and STP test case(s). Section 11 records document approval.

# 2. Interface Overview

The Cart Service is one of four bounded-context microservices in the FreshCart architecture (SDD §2.1–§2.2), responsible for the cart lifecycle: adding, removing, and adjusting line items; real-time price and total calculation; persistence for both guest and authenticated users; and handoff of cart contents at checkout. It is the sole owner of the Cart and Cart_Item entities defined in SRS §3.4 and SDD §3.2. Because Cart_Item.product_id is a logical, cross-service reference rather than a database-enforced foreign key (SDD §3.3), the Cart Service is also a consumer of the Product Search Service's internal product-validation interface, and it is, in turn, a provider to the Checkout/Order Service during order placement (SDD §3.4). The only write to the cart schema by another service is the cart clearing performed inside the Checkout/Order Service's order-placement transaction (CART-INT-02, SDD §3.3).

The diagram below (textual, per the conventions of this ICD) summarizes the Cart Service's interface context:

![PlantUML Diagram](../images/icd-cart-service/media/image1.png)

```
Web Client (Guest or Registered)
      | HTTPS (TLS 1.2+), JSON
      | Authorization: Bearer <accessToken>  (registered)
      | X-Cart-Session-Token: <token>        (guest)
      v
API Gateway  ---->  Cart Service  ---->  PostgreSQL ("cart" schema, Docker)
                        |
                        | internal route (X-Internal-Key) — product validation & pricing
                        v
                Product Search Service
                        ^
                        | internal route (X-Internal-Key + forwarded credential) — acting cart (CART-INT-01)
                        |
         Checkout/Order Service  ---->  Cart Service
```

# 3. Interfacing Entities

Table 3-1 summarizes every entity that interfaces with the Cart Service, the nature of the interface, and the section of this document in which it is fully specified.

| **Interfacing Entity** | **Interface Type** | **Direction (relative to Cart Service)** | **Specified In** |
|----|----|----|----|
| Web Client (via API Gateway) | External, synchronous REST/JSON over HTTPS | Inbound | §5.1 |
| PostgreSQL Database ("cart" schema, Docker container) | Internal, synchronous, PostgreSQL wire protocol | Outbound | §5.2 |
| Product Search Service | Internal, synchronous REST/JSON over the container network, X-Internal-Key header | Outbound (consumed; owned by the Product Search Service ICD) | §5.3 |
| Checkout/Order Service | Internal, synchronous REST/JSON over the container network, X-Internal-Key header plus the customer's forwarded credential (CART-INT-01); cross-schema write within the Checkout order-placement transaction (CART-INT-02) | Inbound (cart retrieval; cart clearing) | §5.4 |

# 4. Cart Identification and Trust Model

Every interface in §5.1 resolves a specific cart using one of two identification schemes, reflecting the guest/authenticated duality established in FR-3.5 and FR-3.6. Credentials are optional on every client-facing endpoint: a request may carry none, an access token, a guest session token, or both (both triggers the guest-cart merge of §4.1). This section defines that scheme once, since it governs the request contract of every external endpoint rather than being repeated within each one.

| **Mode** | **Identifying Credential** | **Persistence** | **Resolution Rule** |
|----|----|----|----|
| Authenticated | Authorization: Bearer \<accessToken\> (JWT issued by the Auth Service) | Persists across sessions and devices, associated with Carts.user_id (FR-3.5) | The Cart Service resolves the user's ACTIVE cart by the token's sub claim. If no ACTIVE cart exists for that user_id, one is created on first use (except on CART-INT-01, §5.4). A supplied Authorization header that is not of the form Bearer \<token\>, or whose access token is invalid or expired, is rejected with 401 UNAUTHORIZED (SDD §5.4); it is never treated as a guest request. |
| Guest | X-Cart-Session-Token: \<opaque token\> | Temporary; the guest cart persists until it has not been used for GUEST_CART_TTL_SECONDS (default 86,400 seconds; environment variable, a positive whole number of seconds — any other value stops the service at startup). The window slides: every request that resolves the guest cart (any CART-EXT endpoint or CART-INT-01) sets its expires_at to GUEST_CART_TTL_SECONDS from that moment. Once expires_at has passed the token no longer resolves the cart, and the cart is marked EXPIRED when the token is next presented (FR-3.6). | The Cart Service resolves the ACTIVE cart whose session_token_hash equals the SHA-256 hash of the presented token, provided its expires_at has not passed; the raw token is never stored. An empty header counts as absent. If the header is absent or the token is unrecognized, lapsed, or names a cart that is no longer ACTIVE, a new guest cart and a new session token (256 random bits, base64url) are created and returned to the client in the X-Cart-Session-Token response header (the same name used on requests), which the client must persist and resend on subsequent requests. |

A request that supplies both an Authorization header and an X-Cart-Session-Token header is treated as authenticated. If the session token resolves an ACTIVE guest cart, the Cart Service first merges that guest cart into the authenticated user's cart under the rule in §4.1 and then processes the request against the merged cart; otherwise the guest token is ignored. The same rule applies to CART-INT-01 (§5.4) when the Checkout/Order Service forwards both credentials, so a guest who logs in during checkout continues with the merged cart.

When a new cart is created, and so when a new session token is issued, depends on the endpoint. CART-EXT-01, CART-EXT-03, and CART-EXT-04 create the cart when they resolve it, before the rest of the request is processed, so a guest request without a resolvable token receives the new token in the X-Cart-Session-Token response header even if the request then fails (for example, 403 FORBIDDEN for an itemId that cannot be in a brand-new cart). CART-EXT-02 creates the cart in the same transaction as its first line item, so a rejected add creates no cart and issues no token. CART-INT-01 never creates a cart for an unresolved credential.

Because the guest session token is itself the complete credential required to read and modify a guest cart, it is treated with the same sensitivity as a bearer token throughout this document (see §9.2). Because X-Cart-Session-Token is a custom response header, the API Gateway (whose CORS policy allows any origin) lists it in Access-Control-Expose-Headers so that the web client can read it, and passes it back on every routed response that carries it.

![PlantUML Diagram](../images/icd-cart-service/media/image2.png)

## 4.1 Guest Cart Merge at Login

FR-3.5 requires an authenticated user's cart to persist across sessions and devices, and FR-3.6 maintains a temporary guest cart identified by a session token. When a guest logs in mid-session, both carts can exist for the same person. The Cart Service resolves this with a one-time merge, performed atomically in a single local transaction on the cart schema before the triggering request is processed:

- Inventory first. The current inventoryCount of every product in the guest cart is obtained through PCAT-INT-01 (§5.3) before anything is written. The writes then run in one transaction that locks both carts rows (SELECT … FOR UPDATE, in cart-id order) and re-checks that the guest cart is still ACTIVE and unexpired; if a concurrent request merged it first, this request performs no merge and carries no merge object.

- Target cart. The authenticated user's ACTIVE cart is the target; if none exists, one is created (on CART-INT-01 as well). The guest cart is never re-assigned to the user; its lines are copied into the target.

- Product in both carts. The quantities are added and the sum is capped at the product's current inventoryCount. The target line keeps its existing unit_price_snapshot and product_name_snapshot. If the cap is 0 — the product's inventory is now 0, or PCAT-INT-01 reports it as not found (no longer in the catalog) — the target line is removed, and the product is listed in adjustedProductIds.

- Product only in the guest cart. The line is added to the target with the guest quantity, capped at the current inventoryCount, and keeps the guest line's unit_price_snapshot and product_name_snapshot. A line whose capped quantity is 0 (inventory now 0, or product not found by PCAT-INT-01) is not added, and the product is listed in adjustedProductIds.

- Guest cart closure. The guest cart's status is set to MERGED and its line items are deleted, so the session token no longer resolves an active cart and a replayed request cannot merge it twice.

- Reporting. The response to the triggering request carries a merge object, { "merged": true, "adjustedProductIds": \[...\] }, listing — in the guest cart's line order — every product whose merged quantity was reduced by the cap, including every line removed or not carried over. The list is empty when nothing was reduced. The merge object is omitted when no merge occurred, including on every later request with the same session token.

- Commit point. On CART-EXT-01, CART-EXT-03, CART-EXT-04, and CART-INT-01 the merge commits in its own transaction before the rest of the request is processed, so it stands even if the request then fails (for example, 403 FORBIDDEN for the itemId, or 409 INSUFFICIENT_INVENTORY from the CART-INT-01 re-check). On CART-EXT-02 the merge runs inside the add's transaction, immediately before the line is written, so the add sees the merged quantities; if the add is rejected (for example, 409 INSUFFICIENT_INVENTORY because the merged quantity plus the requested quantity exceeds inventory), that request's merge is rolled back with it, the guest cart stays ACTIVE, and the merge is performed again on the next request that carries both credentials.

- Failure. If PCAT-INT-01 cannot be reached or answers unexpectedly, no merge occurs, the request fails with 502 DEPENDENCY_UNAVAILABLE, and both carts are left unchanged, so the merge is attempted again on the next request. Any other failure rolls the merge back as well.

A merge is performed only when the session token resolves an ACTIVE, unexpired guest cart (user_id null); a token that resolves no cart, or a cart in any other status, is ignored, and a lapsed guest cart is marked EXPIRED. Traces to FR-3.12; STP TC-CART-009, TC-CART-010.

# 5. Detailed Interface Specifications

## 5.1 External Interface: Client ↔ Cart Service (via API Gateway)

All endpoints in this section are exposed to the client exclusively through the API Gateway, which routes /api/cart and /api/cart/* to the Cart Service container's /cart and /cart/* (dropping the /api prefix) over the internal network (SDD §2.3, §4.5.1). The Gateway terminates TLS 1.2+ when it is given a certificate (TLS_CERT_PATH and TLS_KEY_PATH); in the development and integration environment it is reached at http://localhost:8080 and serves plain HTTP unless those variables are set (a self-signed certificate is produced by npm run certs:generate). The Gateway forwards Authorization, X-Cart-Session-Token, Content-Type, and X-Forwarded-For, and passes back Content-Type and X-Cart-Session-Token. All responses use Content-Type: application/json, per SRS §3.1.4. Every endpoint resolves the acting cart using the identification scheme defined in §4, including the guest-cart merge of §4.1 when it applies.

### 5.1.1 Base Path and Conventions

| **Attribute** | **Value** |
|----|----|
| Base Path | /cart |
| Protocol | HTTPS, TLS 1.2 or higher, at the API Gateway (SRS §3.1.4); plain HTTP only in development, when the Gateway has no certificate configured |
| Content-Type | application/json (request and response) |
| Character Encoding | UTF-8 |
| Identifier Format | UUID v4, string representation |
| Monetary Format | Decimal string with two fractional digits, e.g. "4.99", in the store's base currency |
| Error Format | See §7 (uniform structured error envelope) |

### CART-EXT-01 GET /cart — Retrieve Current Cart

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Cart Service |
| Authentication Required | Optional: none, Authorization Bearer JWT, X-Cart-Session-Token, or both (both triggers the guest-cart merge, §4.1); see §4 |
| Traces To | FR-3.4, FR-3.5, FR-3.6, FR-3.12; STP TC-CART-007, TC-CART-008, TC-CART-009, TC-CART-010, TC-CART-011, TC-CART-012 |

![PlantUML Diagram](../images/icd-cart-service/media/image3.png)

Returns the full contents and computed total of the acting cart, resolved per §4. If no cart yet exists for the resolved identity, an empty cart is created (and, for a guest, a new session token is issued) rather than returning an error, since a cart's existence is implicit in the act of asking for it.

**Request Headers:**

```
Authorization: Bearer <accessToken>  (authenticated; omit for guest)
X-Cart-Session-Token: <token>  (guest; omit if authenticated, omit entirely on first-ever request)
```

**Success Response:**

```json
200 OK
{
  "cartId": "UUID",
  "status": "ACTIVE",
  "items": [
    {
      "id": "UUID",
      "productId": "UUID",
      "name": "string",
      "quantity": 2,
      "unitPriceSnapshot": "4.99",
      "lineTotal": "9.98"
    }
  ],
  "subtotal": "9.98",
  "itemCount": 2,
  "merge": { "merged": true, "adjustedProductIds": ["UUID"] }   (present only when a guest-cart merge occurred, §4.1)
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 401 | UNAUTHORIZED | An Authorization header was supplied but its access token is invalid (malformed, bad signature, wrong token type) or expired; a single code covers every access-token failure (SDD §5.4). |
| 502 | DEPENDENCY_UNAVAILABLE | A guest-cart merge was required (§4.1) but the Product Search Service could not be reached; neither cart was changed. |

**Side Effects / Internal Interactions:** May create a new, empty Cart row (and, for a guest, an X-Cart-Session-Token response header carrying the newly issued token) when no existing cart is resolved. May perform a guest-cart merge (§4.1) before the cart is read.

### CART-EXT-02 POST /cart/items — Add Item to Cart

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Cart Service |
| Authentication Required | Optional: none, Authorization Bearer JWT, X-Cart-Session-Token, or both (both triggers the guest-cart merge, §4.1); see §4 |
| Traces To | FR-3.1, FR-3.4; STP TC-CART-001, TC-CART-002, TC-CART-003, TC-CART-007 |

![PlantUML Diagram](../images/icd-cart-service/media/image4.png)

Adds a product, in a specified quantity, to the acting cart (FR-3.1). Before the line item is created, the Cart Service validates the product's existence and retrieves its current price via the consumed interface in §5.3; that price is persisted as an immutable snapshot on the new cart item (unit_price_snapshot), so that later catalog price changes do not retroactively alter this cart's total. If the product is already present in the cart, its quantity is incremented rather than a duplicate line item being created, consistent with the composite uniqueness constraint on (cart_id, product_id) (SRS §3.4).

**Request Headers:**

```
Content-Type: application/json
Authorization: Bearer <accessToken>  (authenticated; omit for guest)
X-Cart-Session-Token: <token>  (guest)
```

**Request Body (JSON):**

```json
{
  "productId": "UUID, required",
  "quantity": "integer, required, >= 1"
}
```

**Success Response:**

The response body is the full, updated Cart representation (Table 6-1), so the client receives the updated line-item and cart-total pricing in the same response (FR-3.4).

```json
201 Created
{
  "cartId": "UUID",
  "status": "ACTIVE",
  "items": [
    {
      "id": "UUID",
      "productId": "UUID",
      "name": "string",
      "quantity": 2,
      "unitPriceSnapshot": "4.99",
      "lineTotal": "9.98"
    }
  ],
  "subtotal": "9.98",
  "itemCount": 2,
  "merge": { "merged": true, "adjustedProductIds": ["UUID"] }   (present only when a guest-cart merge occurred, §4.1)
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | productId is missing or not a well-formed UUID, or quantity is missing or not an integer of at least 1 (details: { "field": "productId" \| "quantity" }; productId is checked first); or the request body is not valid JSON. |
| 401 | UNAUTHORIZED | An Authorization header was supplied but its access token is invalid or expired (SDD §5.4). |
| 404 | PRODUCT_NOT_FOUND | The Product Search Service reports that no product exists with the given productId (§5.3); details: { "productId": "UUID" }. |
| 409 | INSUFFICIENT_INVENTORY | The requested quantity, or the quantity already in the cart (after any guest-cart merge, §4.1) plus the requested quantity, exceeds the product's currently available inventory; details: { "available": \<inventoryCount\> }. No change is made, and a merge performed by this request is rolled back (§4.1). |
| 502 | DEPENDENCY_UNAVAILABLE | The Product Search Service could not be reached to validate the product and price; the add operation is rejected rather than proceeding without a validated price (NFR §3.6.1). Also returned when a required guest-cart merge (§4.1) could not reach the Product Search Service; neither cart was changed. |

**Side Effects / Internal Interactions:** Invokes PCAT-INT-01 on the Product Search Service (§5.3) to validate the product and obtain its current price and inventory count before persisting the cart item. When no cart resolves, the new cart (and, for a guest, the session token returned in the X-Cart-Session-Token response header) is created in the same transaction as the line item, so a rejected add leaves no cart behind and issues no token (§4). A required guest-cart merge (§4.1) runs inside the same transaction, before the line is written.

### CART-EXT-03 PATCH /cart/items/{itemId} — Adjust Item Quantity

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Cart Service |
| Authentication Required | Optional: none, Authorization Bearer JWT, X-Cart-Session-Token, or both (both triggers the guest-cart merge, §4.1); see §4 |
| Traces To | FR-3.3, FR-3.4; STP TC-CART-005, TC-CART-006, TC-CART-007 |

![PlantUML Diagram](../images/icd-cart-service/media/image5.png)

Increases or decreases the quantity of an existing cart item, subject to available inventory (FR-3.3). The Cart Service re-invokes the consumed interface in §5.3 to confirm that the requested quantity does not exceed current inventory; the item's unit_price_snapshot is not refreshed by this operation, only its quantity. Setting quantity to 0 is rejected; DELETE (§CART-EXT-04) is used to remove an item entirely.

**Request Headers:**

```
Content-Type: application/json
Authorization: Bearer <accessToken>  (authenticated; omit for guest)
X-Cart-Session-Token: <token>  (guest)
```

**Request Body (JSON):**

```json
{
  "quantity": "integer, required, >= 1"
}
```

**Success Response:**

The response body is the full, updated Cart representation (Table 6-1).

```json
200 OK
{
  "cartId": "UUID",
  "status": "ACTIVE",
  "items": [
    {
      "id": "UUID",
      "productId": "UUID",
      "name": "string",
      "quantity": 3,
      "unitPriceSnapshot": "4.99",
      "lineTotal": "14.97"
    }
  ],
  "subtotal": "14.97",
  "itemCount": 3,
  "merge": { "merged": true, "adjustedProductIds": ["UUID"] }   (present only when a guest-cart merge occurred, §4.1)
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | quantity is missing, zero, negative, or non-integer (details: { "field": "quantity" }); or the request body is not valid JSON. Checked before the cart is resolved, so nothing is created or merged. |
| 401 | UNAUTHORIZED | An Authorization header was supplied but its access token is invalid or expired (SDD §5.4). |
| 403 | FORBIDDEN | No item with the given identifier exists in the resolved cart. Returned uniformly whether the itemId is malformed, does not exist, or belongs to another cart, so the response never discloses whether the item exists (§9.2). |
| 404 | PRODUCT_NOT_FOUND | The Product Search Service reports that the item's product no longer exists in the catalog (§5.3); details: { "productId": "UUID" }. The quantity is not changed. |
| 409 | INSUFFICIENT_INVENTORY | The requested quantity exceeds the product's currently available inventory; details: { "available": \<inventoryCount\> }. The quantity is not changed. |
| 502 | DEPENDENCY_UNAVAILABLE | The Product Search Service could not be reached to validate current inventory; the quantity is not changed. Also returned when a required guest-cart merge (§4.1) could not reach the Product Search Service; neither cart was changed. |

**Side Effects / Internal Interactions:** Invokes PCAT-INT-01 on the Product Search Service (§5.3) to re-validate inventory for the new quantity, after the item has been found in the resolved cart. Resolves (and if necessary creates) the acting cart, including any guest-cart merge (§4.1), before the itemId is looked up, so these occur even when the request then fails with 403, 404, 409, or 502 (§4).

### CART-EXT-04 DELETE /cart/items/{itemId} — Remove Item from Cart

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Cart Service |
| Authentication Required | Optional: none, Authorization Bearer JWT, X-Cart-Session-Token, or both (both triggers the guest-cart merge, §4.1); see §4 |
| Traces To | FR-3.2, FR-3.4; STP TC-CART-004, TC-CART-005, TC-CART-007 |

![PlantUML Diagram](../images/icd-cart-service/media/image6.png)

Removes a product entirely from the acting cart (FR-3.2), regardless of its quantity.

**Request Headers:**

```
Authorization: Bearer <accessToken>  (authenticated; omit for guest)
X-Cart-Session-Token: <token>  (guest)
```

**Success Response:**

The response body is the full, updated Cart representation (Table 6-1), without the removed line.

```json
200 OK
{
  "cartId": "UUID",
  "status": "ACTIVE",
  "items": [],
  "subtotal": "0.00",
  "itemCount": 0,
  "merge": { "merged": true, "adjustedProductIds": ["UUID"] }   (present only when a guest-cart merge occurred, §4.1)
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 401 | UNAUTHORIZED | An Authorization header was supplied but its access token is invalid or expired (SDD §5.4). |
| 403 | FORBIDDEN | No item with the given identifier exists in the resolved cart. Returned uniformly whether the itemId is malformed, does not exist, or belongs to another cart, so the response never discloses whether the item exists (§9.2). |
| 502 | DEPENDENCY_UNAVAILABLE | A guest-cart merge was required (§4.1) but the Product Search Service could not be reached; neither cart was changed. |

**Side Effects / Internal Interactions:** Does not call the Product Search Service except for a required guest-cart merge (§4.1). Resolves (and if necessary creates) the acting cart, including any merge, before the itemId is looked up (§4).

## 5.2 Internal Interface: Cart Service ↔ PostgreSQL Database

The Cart Service owns a dedicated "cart" schema within the shared, Dockerized PostgreSQL instance (SRS §3.4, §3.5; SDD §2.1, §2.3). The schema and its tables are created by the Cart Service's own versioned up/down migrations, not by the database initialization script, which performs only database-level setup. Other services use cart data through the interfaces of §5.1 and §5.4; the only direct access by another service is described below. The connection is made over TCP using a standard PostgreSQL client library (e.g., node-postgres / pg), with the connection string supplied via the CART_DB_URL environment variable, never hard-coded (SRS §3.5).

| **Table** | **Key Columns** | **Purpose / Notes** |
|----|----|----|
| carts | id (PK, UUID), user_id (nullable, logical reference to auth users.id), session_token_hash (nullable, unique), expires_at (nullable), status, created_at, updated_at | Exactly one of user_id and session_token_hash is set; at most one ACTIVE cart per user_id (partial unique index). user_id is null for a guest cart, which is instead identified by session_token_hash, the SHA-256 hash of its session token (FR-3.6); the raw token is never stored. expires_at is the end of the guest cart's inactivity window (GUEST_CART_TTL_SECONDS after its last use, §4). status is ACTIVE, CONVERTED (cleared by the order-placement transaction, CART-INT-02), MERGED (guest cart merged at login, §4.1), or EXPIRED (guest cart unused for GUEST_CART_TTL_SECONDS, §4). |
| cart_items | id (PK, UUID), cart_id (FK → carts.id), product_id (logical reference, not FK-enforced), quantity (≥ 1), unit_price_snapshot (numeric(12,2), ≥ 0), product_name_snapshot, created_at, updated_at | Composite uniqueness enforced on (cart_id, product_id), so a product appears at most once per cart (SRS §3.4). unit_price_snapshot and product_name_snapshot are captured at CART-EXT-02 time (or carried over from the guest line by a merge, §4.1) and are not altered by later catalog changes. Lines are returned oldest first (created_at, then id). |

Because product_id is a logical, cross-service reference (SDD §3.3), no database-level foreign-key constraint is enforced between cart_items and the Product Search Service's products table; referential correctness is instead enforced at the interface level by the synchronous validation call described in §5.3, invoked before a cart_items row is written or its quantity changed.

Direct access by another service (SRS §3.4; SDD §3.3): the Checkout/Order Service's order-placement transaction locks the originating carts row and clears it (CART-INT-02, §5.4). This is the only write to the cart schema made by another service. All services connect to the database with the same role; no per-service privilege restrictions are configured.

## 5.3 Consumed Interface: Cart Service → Product Search Service

The Cart Service is a consumer, not the owner, of this interface; it is fully specified in the FreshCart Product Search Service ICD as interface PCAT-INT-01 (GET /internal/products/{productId}). It is summarized here, from the Cart Service's point of view, because CART-EXT-02 and CART-EXT-03 both depend on it, and because the design constraint it imposes — caching the returned price as a snapshot rather than re-querying on every mutation — is central to how the Cart Service meets the 1-second cart-pricing target of SRS §3.3 (SDD §4.3).

| **Attribute** | **Value** |
|----|----|
| Owning ICD | FreshCart Product Search Service ICD, §4.3, interface PCAT-INT-01 |
| Method / Path | GET /internal/products/{productId} |
| Authentication | X-Internal-Key header only; no customer credential is forwarded (Product Search Service ICD §4.4) |
| Invoked By | CART-EXT-02 (at add-time, to obtain the price snapshot and confirm existence); CART-EXT-03 (at quantity-adjustment time, to re-check available inventory); the guest-cart merge (§4.1, to cap merged quantities); CART-INT-01 (pre-checkout availability re-check, FR-3.9) |
| Response Fields Consumed | id, name and price (persisted as cart_items.product_name_snapshot and cart_items.unit_price_snapshot on CART-EXT-02 only), inventoryCount (compared against the requested quantity on CART-EXT-02 and CART-EXT-03, used as the cap in the guest-cart merge, and compared against each line on CART-INT-01). Other fields are ignored. |
| Failure Handling | A 404 from this interface is surfaced to the client as 404 PRODUCT_NOT_FOUND on CART-EXT-02 and CART-EXT-03; in the guest-cart merge (§4.1) and the CART-INT-01 re-check it is treated as zero inventory. A call that fails, times out (2 seconds), answers with any other non-success status (including 401 for a mismatched X-Internal-Key), or returns a body without id, name, price, and inventoryCount is surfaced as 502 DEPENDENCY_UNAVAILABLE rather than allowing the cart mutation to proceed unvalidated (NFR §3.6.1). |

## 5.4 Internal Interface: Checkout/Order Service ↔ Cart Service (Order Conversion)

SRS §3.4 and SDD §3.4 require that inventory decrement, order creation, payment recording, and cart clearing commit in a single all-or-nothing database transaction, with payment authorized before that transaction opens. The Cart Service takes part in two ways. Before authorization, the Checkout/Order Service reads the cart through CART-INT-01, which also re-validates availability (FR-3.9). After authorization, the Checkout/Order Service's own order-placement transaction clears the cart directly in the cart schema (CART-INT-02), a direct cross-schema write (SDD §3.3). If authorization fails, or that transaction rolls back, the cart is left ACTIVE and intact (NFR §3.6.1).

### CART-INT-01 GET /internal/carts/current — Resolve and Retrieve the Acting Cart (Service-to-Service)

| **Attribute** | **Value** |
|----|----|
| Direction | Checkout/Order Service → Cart Service |
| Authentication Required | Yes (X-Internal-Key header, plus the customer's forwarded credential: Authorization: Bearer \<accessToken\> and/or X-Cart-Session-Token; both triggers the guest-cart merge of §4.1; see §9.4) |
| Traces To | FR-3.9, FR-3.10, FR-3.12; STP TC-CART-015, TC-CART-016, TC-DB-002 |

Not exposed through the API Gateway; reachable only over the internal container network. The Checkout/Order Service forwards the credential its own client presented, and the Cart Service resolves the acting cart exactly as in §4, including the guest-cart merge of §4.1 when both credentials are present (which creates the user's cart as the merge target if they have none), except that it never otherwise creates a cart and issues no session token: if no ACTIVE cart is resolved, it returns 404 CART_NOT_FOUND. Resolving a guest cart extends its expires_at as on every other use (§4). Before returning, the Cart Service re-checks every line's quantity against current inventory through PCAT-INT-01 (FR-3.9). Lines are returned oldest first; an empty ACTIVE cart is returned as 200 with an empty items array (the Checkout/Order Service decides how to treat it). The response carries the cartId, which the Checkout/Order Service records in its checkout session, and the same line-item detail as CART-EXT-01, from which the Checkout/Order Service builds the order summary and the amount to authorize (FR-4.9) and later copies product names, quantities, and prices into its Order_Item records (FR-4.10, FR-4.11, FR-4.12). It is called before payment authorization, outside any database transaction (SDD §3.4, step 1).

**Request Headers:**

```
X-Internal-Key: <INTERNAL_API_KEY>
Authorization: Bearer <accessToken>   (registered customer, forwarded)
X-Cart-Session-Token: <token>         (guest, forwarded)
```

**Success Response:**

```json
200 OK
{
  "cartId": "UUID",
  "status": "ACTIVE",
  "items": [
    {
      "id": "UUID",
      "productId": "UUID",
      "name": "string",
      "quantity": 2,
      "unitPriceSnapshot": "4.99",
      "lineTotal": "9.98"
    }
  ],
  "subtotal": "9.98",
  "merge": { "merged": true, "adjustedProductIds": ["UUID"] }   (present only when a guest-cart merge occurred, §4.1)
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 401 | UNAUTHORIZED | The X-Internal-Key header is missing or wrong (checked first, before anything else; message "A valid X-Internal-Key header is required."), or a forwarded access token is invalid or expired (message "A valid bearer access token is required."; SDD §5.4). |
| 404 | CART_NOT_FOUND | No ACTIVE cart is resolved from the forwarded credential (no credential forwarded, an unrecognized or lapsed guest token, a guest cart that is CONVERTED or MERGED, or a registered user with no ACTIVE cart). The Cart Service does not create one. |
| 409 | INSUFFICIENT_INVENTORY | One or more lines exceed current inventory, or their product no longer exists in the catalog (PCAT-INT-01 404, treated as zero inventory); details.productIds lists them, in line order (FR-3.9). A guest-cart merge performed by this request has already been committed (§4.1). |
| 502 | DEPENDENCY_UNAVAILABLE | The Product Search Service could not be reached to re-validate availability, or to complete a required guest-cart merge (§4.1; neither cart was changed). |

![PlantUML Diagram](../images/icd-cart-service/media/image7.png)

### CART-INT-02 Clear Cart within the Order-Placement Transaction (Cross-Schema Write by the Checkout/Order Service)

| **Attribute** | **Value** |
|----|----|
| Direction | Checkout/Order Service → cart schema (direct database write; no HTTP route) |
| Authentication Required | Not applicable (database-level). Executed by the Checkout/Order Service on its own database connection, inside its order-placement transaction (§5.2). |
| Traces To | FR-3.10, FR-3.11, SRS §3.4; STP TC-CART-016, TC-CART-017, TC-DB-002 |

Marks the cart's status as CONVERTED and removes its line items. It is executed by the Checkout/Order Service inside its order-placement transaction, after payment has been authorized and together with the inventory decrement, order creation, and payment recording, so that all of them commit or roll back together (SRS §3.4; SDD §3.4, step 2). A subsequent CART-EXT-01 call by the same client returns a new, empty, active cart. It is never invoked by the client and has no HTTP route.

**Statements (executed in the caller's transaction, after the carts row has been locked with SELECT … FOR UPDATE):**

```sql
UPDATE cart.carts SET status = 'CONVERTED' WHERE id = :cartId AND status = 'ACTIVE';
DELETE FROM cart.cart_items WHERE cart_id = :cartId;
```

**Outcome:**

```
Exactly one carts row is updated, and the order-placement transaction continues to commit.
```

**Guard Conditions:**

| **Result** | **Raised to Caller** | **Condition and Handling** |
|----|----|----|
| Zero rows updated | CART_ALREADY_CONVERTED | The cart is no longer ACTIVE (converted by a prior or concurrent order, merged, or expired). The Checkout/Order Service rolls back the whole order-placement transaction, voids the authorization, and returns 409 CART_ALREADY_CONVERTED to its client. |
| Database error | — | Any failure rolls back the whole order-placement transaction; the cart remains ACTIVE and intact. |

This operation is not idempotent and is not described as such: it succeeds at most once per cart, and the ACTIVE-status guard is what makes a repeat safe. A client retry of order confirmation is answered by the Checkout/Order Service's Idempotency-Key replay (Checkout/Order Service ICD §9.6), which returns the original order without re-executing this write.

**Side Effects / Internal Interactions:** Deletes all cart_items rows for the cart and sets carts.status = CONVERTED. Does not delete the carts row itself, preserving it as a historical reference for the order it backed.

# 6. Data Element Definitions

## 6.1 Cart Representation (Table 6-1)

Returned by CART-EXT-01 (200), CART-EXT-02 (201), CART-EXT-03 (200), and CART-EXT-04 (200), and by CART-INT-01, which omits itemCount.

| **Field** | **Type** | **Description** |
|----|----|----|
| cartId | UUID | Cart identifier. |
| status | enum | ACTIVE, CONVERTED, MERGED, or EXPIRED (see Table 6-3). |
| items | array | Zero or more cart-item objects (Table 6-2). |
| subtotal | decimal string | Sum of all items' lineTotal values. |
| itemCount | integer | Sum of all items' quantity values (CART-EXT-01 through CART-EXT-04; omitted by CART-INT-01). |
| merge | object, optional | Present only on the response to the request that triggered a guest-cart merge (§4.1): merged (boolean) and adjustedProductIds (array of UUID). |

## 6.2 Cart Item Entity (Table 6-2)

| **Field** | **Type** | **Constraints / Notes** |
|----|----|----|
| id | UUID | Primary key. |
| cart_id | UUID (FK) | References carts.id. |
| product_id | UUID | Logical reference to a Product Search Service product; not a database-enforced foreign key (§5.2). |
| quantity | integer | ≥ 1. A quantity of 0 is not a valid state; the item is removed instead (CART-EXT-04). |
| unit_price_snapshot | decimal | Captured once, at CART-EXT-02 time, from the Product Search Service's current price. Immutable thereafter. |
| product_name_snapshot | string | Captured once, at CART-EXT-02 time, from the Product Search Service's product name; returned as name. Immutable thereafter. |
| lineTotal (derived) | decimal string | quantity × unit_price_snapshot; computed on read, not stored. |

## 6.3 Cart Entity (Table 6-3)

| **Field** | **Type** | **Constraints / Notes** |
|----|----|----|
| id | UUID | Primary key. |
| user_id | UUID, nullable (logical reference) | References the Auth Service's Users entity by identifier only (logical reference, per SDD §3.3); null for a guest cart. |
| session_token_hash | string, nullable | SHA-256 hash of the opaque, high-entropy guest session token; the raw token is never stored. Null for an authenticated user's cart. |
| expires_at | datetime (ISO-8601, UTC), nullable | Guest carts only: last use plus GUEST_CART_TTL_SECONDS (default 86,400 seconds), reset to GUEST_CART_TTL_SECONDS from now on every request that resolves the cart (sliding inactivity window, §4); null for an authenticated user's cart. |
| status | enum | ACTIVE (default), CONVERTED (set by CART-INT-02), MERGED (guest cart merged at login, §4.1), or EXPIRED (a guest cart unused for GUEST_CART_TTL_SECONDS, per FR-3.6 and §4; set when its token is next presented after expires_at has passed — until then the lapsed cart is simply no longer resolved). |
| created_at | datetime (ISO-8601, UTC) | Set when the cart row is first created. |
| updated_at | datetime (ISO-8601, UTC) | Set when the cart's status changes or a merge writes to it. |

# 7. Common Error Response Format and Error Code Catalog

Per SDD §5.4 and NFR §3.6.1, every Cart Service interface returns errors using the following structured envelope. Internal implementation details (stack traces, raw database error text) are never included in the details object.

```json
{
  "error": {
    "code": "STRING_ERROR_CODE",
    "message": "Human-readable description",
    "details": {}
  }
}
```

In addition to the conditions listed in each endpoint's error table, 500 INTERNAL_ERROR and 503 SERVICE_UNAVAILABLE (database unreachable; no change made; retryable) apply to every endpoint, and 429 RATE_LIMITED applies to every public endpoint routed through the API Gateway. The Gateway's rate limit is one fixed-window budget per source IP shared across all routed public endpoints of all services (RATE_LIMIT_MAX, default 100 requests, per RATE_LIMIT_WINDOW_MS, default 60,000 ms); a request over budget gets 429 RATE_LIMITED with a Retry-After header (seconds), and every routed response carries RateLimit-Limit, RateLimit-Remaining, and RateLimit-Reset. Internal endpoints are never routed through the Gateway and never return 429. The Gateway itself also answers 502 DEPENDENCY_UNAVAILABLE when the Cart Service cannot be reached or does not answer within 30 seconds, and 400 VALIDATION_ERROR for a request body over 1 MB. A request body that is not valid JSON is answered with 400 VALIDATION_ERROR ("The request body could not be parsed as JSON."). The details object is always present ({} when there is nothing to add). Every access-token failure (invalid or expired) is reported as 401 UNAUTHORIZED, per the rule for non-Auth services in SDD §5.4.

## 7.1 Error Code Catalog (Table 7-1)

| **HTTP Status** | **Error Code** | **Meaning** |
|----|----|----|
| 400 | VALIDATION_ERROR | A request body field failed format, type, or range validation (details.field names it), or the request body is not valid JSON. A malformed itemId path parameter is not a validation error; it yields 403 FORBIDDEN (below). |
| 401 | UNAUTHORIZED | A supplied Authorization header is not of the form Bearer \<token\>, or its access token is invalid (malformed, bad signature, wrong token type) or expired (SDD §5.4), or an internal request lacks a valid X-Internal-Key header ("A valid X-Internal-Key header is required."). |
| 403 | FORBIDDEN | The referenced cart item id is malformed, does not exist in the resolved cart, or belongs to a different cart (IDOR control); returned uniformly in all cases (§9.2, SDD §5.4). |
| 404 | CART_NOT_FOUND | CART-INT-01 resolved no ACTIVE cart (internal endpoint only; the client-facing GET /cart never returns this code, per CART-EXT-01). |
| 404 | PRODUCT_NOT_FOUND | The Product Search Service reports that the referenced product does not exist. |
| 409 | INSUFFICIENT_INVENTORY | The requested quantity exceeds the product's currently available inventory. |
| 409 | CART_ALREADY_CONVERTED | The CART-INT-02 guard found the cart no longer ACTIVE. Not returned by any Cart Service HTTP endpoint; the Checkout/Order Service returns it to its own client (§5.4). |
| 429 | RATE_LIMITED | The client's source IP has exceeded its request budget, one budget shared across all routed public endpoints (API Gateway control; Retry-After gives the seconds to wait). Never returned by internal endpoints. |
| 502 | DEPENDENCY_UNAVAILABLE | The Product Search Service could not be reached to validate a product, price, or inventory level, or to complete a guest-cart merge. |
| 500 | INTERNAL_ERROR | An unexpected server-side failure occurred; no implementation detail is disclosed. |
| 503 | SERVICE_UNAVAILABLE | The database is temporarily unreachable; the request made no change and may be retried (STP TC-INT-006). |

# 8. Performance and Reliability Interface Considerations

SRS §3.3 assigns a quantitative pricing-latency target to cart update operations specifically; because it is expressed at the level of client-observable interface behavior, it is restated here as a binding constraint on the interfaces in §5.1.

| **Constraint** | **Applies To** | **Target** | **Traces To** |
|----|----|----|----|
| Pricing update latency | CART-EXT-02, CART-EXT-03, CART-EXT-04 | Reflects updated line-item and cart-total pricing to the client within 1 second under nominal load; each of these endpoints returns the full updated Cart representation (Table 6-1, including subtotal and itemCount) in its success response. | SRS §3.3; STP TC-PERF-002 |
| Snapshot-based recalculation | CART-EXT-01 (subtotal computation) | Cart totals are computed from already-cached unit_price_snapshot values rather than re-querying the Product Search Service on every read, so that GET /cart remains fast independent of Product Search Service latency (SDD §4.3 design notes). | SDD §4.3 |

## 8.1 Reliability and Graceful Degradation

Per NFR §3.6.1, a failure of the consumed interface in §5.3 must not leave the cart in a partial or inconsistent state. CART-EXT-02 and CART-EXT-03 therefore treat an unreachable or timed-out Product Search Service as a rejected mutation (502 DEPENDENCY_UNAVAILABLE) rather than proceeding with a stale or assumed price; no cart_items row is written, and no existing row's quantity is changed, until the dependent call succeeds. CART-INT-02 (clear cart) runs inside the Checkout/Order Service's order-placement transaction (§5.4), so a failure anywhere in that transaction leaves the cart ACTIVE and intact; a repeat is prevented by the ACTIVE-status guard rather than by idempotency. The guest-cart merge (§4.1) likewise changes neither cart if PCAT-INT-01 is unavailable.

# 9. Security Considerations

## 9.1 Transport Security

The client-facing interfaces in §5.1 require HTTPS with TLS 1.2 or higher, terminated at the API Gateway; plaintext client connections are rejected there (SRS §3.6.3, STP TC-SEC-003). The Gateway enforces this when it is configured with a certificate (TLS_CERT_PATH and TLS_KEY_PATH, minimum TLS 1.2); without them it serves plain HTTP, which is acceptable only in development (http://localhost:8080 in the integration environment). The internal calls in §5.3 and §5.4 (PCAT-INT-01 and CART-INT-01) use plain HTTP on the internal container network (SDD §5.3).

## 9.2 Cart Ownership and IDOR Controls

For an authenticated request, the Cart Service resolves the cart strictly by the JWT's sub claim (§4); a request cannot address another user's cart by guessing or supplying a different cartId, because no client-facing endpoint in §5.1 accepts a cartId at all — the acting cart is always implicit in the caller's credential. CART-EXT-03 and CART-EXT-04 return the same 403 FORBIDDEN response whether the itemId is malformed, does not exist at all, or belongs to a different cart than the one just resolved, so the response never discloses whether the item exists elsewhere (SDD §5.4), satisfying SRS §3.6.3 and STP TC-SEC-006. A guest-cart merge (§4.1) happens only on a request that also carries a valid access token, so a guest cart can be merged only into the cart of the authenticated user presenting its session token.

For a guest request, the X-Cart-Session-Token itself is the only access control: possession of the token is sufficient to read and modify the cart it identifies. Consequently, the token is generated with cryptographically strong randomness and sufficient length to resist guessing, is never included in a URL (only in the X-Cart-Session-Token request and response header, to avoid exposure in server logs or browser history), and travels over TLS between the client and the API Gateway; inside the system it is forwarded only over the internal container network (CART-INT-01, §9.1).

## 9.3 Input Validation and Injection Mitigation

All request bodies and path parameters accepted by §5.1 are validated server-side against the schemas defined there before use in any database query; a malformed itemId is treated as an unknown item and answered with the uniform 403 FORBIDDEN of §9.2 rather than 400; parameterized queries are used exclusively for all "cart" schema access (§5.2), mitigating SQL injection per SRS §3.6.3 and STP TC-SEC-005.

## 9.4 Internal Trust Boundary

The internal endpoint CART-INT-01 (§5.4) is not reachable through the API Gateway, which answers every /internal/* path with 404 RESOURCE_NOT_FOUND. It requires the shared X-Internal-Key header and the customer's forwarded credential, which the Cart Service verifies exactly as on the client-facing endpoints, so an internal caller can obtain only the cart that the customer's own credential resolves (Auth Service ICD §4.3; SDD §4.5.2). CART-INT-02 has no HTTP route; it runs inside the Checkout/Order Service's order-placement transaction (§5.2).

# 10. Requirements Traceability Matrix

This matrix maps every interface defined in Section 5 to its governing SRS functional requirement(s) and the corresponding STP test case(s), to be maintained as a living artifact through implementation and test execution.

| **Interface ID** | **Endpoint / Component** | **Traces to FR(s)** | **STP Test Case ID(s)** |
|----|----|----|----|
| CART-EXT-01 | GET /cart | FR-3.4, FR-3.5, FR-3.6, FR-3.12 | TC-CART-007, TC-CART-008, TC-CART-009, TC-CART-010, TC-CART-011, TC-CART-012 |
| CART-EXT-02 | POST /cart/items | FR-3.1, FR-3.4 | TC-CART-001, TC-CART-002, TC-CART-003, TC-CART-007 |
| CART-EXT-03 | PATCH /cart/items/{itemId} | FR-3.3, FR-3.4 | TC-CART-005, TC-CART-006, TC-CART-007 |
| CART-EXT-04 | DELETE /cart/items/{itemId} | FR-3.2, FR-3.4 | TC-CART-004, TC-CART-005, TC-CART-007 |
| §4.1 | Guest Cart Merge at Login | FR-3.12 | TC-CART-009, TC-CART-010 |
| §5.2 | Cart Service ↔ PostgreSQL | SRS §3.4 | TC-DB-001, TC-DB-003 |
| §5.3 | Cart Service → Product Search Service (consumed) | FR-3.1, FR-3.3, FR-3.9 | TC-CART-001, TC-CART-002, TC-CART-003, TC-CART-005, TC-CART-006, TC-CART-015 |
| CART-INT-01 | GET /internal/carts/current | FR-3.9, FR-3.10, FR-3.12 | TC-CART-015, TC-CART-016, TC-DB-002 |
| CART-INT-02 | Cart clearing in order-placement transaction (cross-schema write) | FR-3.10, FR-3.11, SRS §3.4 | TC-CART-016, TC-CART-017, TC-DB-002 |
| §8.1 | Reliability / Graceful Degradation | SRS §3.6.1 | TC-REL-001, TC-REL-002 |
| §9.2 | Cart Ownership / IDOR Controls | SRS §3.6.3 | TC-SEC-006 |

# 11. Approval

This Interface Control Document requires review and approval by the following stakeholders prior to implementation of any interface described herein.

| **Role**                             | **Name** | **Signature** | **Date** |
|--------------------------------------|----------|---------------|----------|
| Software Architect                   |          |               |          |
| Cart Service Lead Engineer           |          |               |          |
| Product Search Service Lead Engineer |          |               |          |
| Checkout/Order Service Lead Engineer |          |               |          |
| QA / Test Lead                       |          |               |          |
| Security Lead                        |          |               |          |
