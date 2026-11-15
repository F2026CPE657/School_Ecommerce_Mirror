**Interface Control Document**

for

**FreshCart Product Search Service**

*Search, Category Navigation, Filtering, Product Detail, and Featured-Product Interfaces*

Prepared in conformance with IEEE Std 1016-2009 interface-design conventions

Traceable to: FreshCart SRS v1.2, FreshCart SDD v1.2, and FreshCart STP v1.1

Version 1.2 \| Document Status: Draft \| Date: October 11, 2026

# Document Control

| **Version** | **Date** | **Author** | **Description of Change** |
|----|----|----|----|
| 1.0 | 2026-09-20 | Quality Assurance / Architecture Team | Initial draft, derived from FreshCart SRS v1.0, SDD v1.0, and STP v1.0. |
| 1.1 | 2026-10-11 | Quality Assurance / Architecture Team | Aligned with SRS v1.1 and SDD v1.1: sort parameter added to PCAT-EXT-01 (FR-2.10); index requirement tied to FR-2.11; schema renamed "search" per SDD §3.2; Checkout inventory-decrement cross-schema write documented (§4.5); performance rows not present in SRS v1.1 §3.3 removed; "web client" wording; FR references and RTM corrected. |
| 1.2 | 2026-10-11 | Quality Assurance / Architecture Team | Renumbered to SRS v1.2, in which compound functional requirements were split into single requirements and FR-1.14 was removed (cart persistence is now FR-3.5 only). FR references, Traces To rows, and the RTM updated accordingly. STP test case references updated to STP v1.1 numbering. |
| 1.2 (amended) | 2026-10-26 | Development Team | Conformance amendments: "search" schema created by the service's own versioned migrations (§4.2) and index list aligned with them (§4.2.1); product images are zero or more (§4.1, §4.2, §5.2); primary image = lowest sort_order, ties by id, null if none (Tables 5-1, 5-4); totalPages = 0 when totalItems = 0 and a page beyond totalPages returns 200 with empty items (PCAT-EXT-01, Table 5-5); priceMin/priceMax must be non-negative decimals with up to 2 fractional digits, else 400 (PCAT-EXT-01); malformed path ids on PCAT-EXT-02/04 and PCAT-INT-01 return 404 RESOURCE_NOT_FOUND (§8.3); sort and parentId added to validated parameters (§8.3); PCAT-INT-01 stated as key-only and public endpoints ignore Authorization (§4.4); 500/503/429 applicability sentence added (§6); 429 limited to Gateway-routed public endpoints (Table 6-1, §8.4); PCAT-INT-01 Traces To and RTM: TC-CART-005 replaced by TC-INT-008; Gateway routing described as built (§4.1). §4.2.1 also lists the B-tree indexes on price and lower(brand); PCAT-EXT-01 sort ties broken by product id. Stage E: documented as implemented: sort ties (relevance included) broken by product id; featured products ordered by name, then id (PCAT-EXT-05), and categories and subcategories by name, then id (PCAT-EXT-03/04); a well-formed but unknown category filter returns an empty page; 400 conditions completed (pageSize below 1, non-integer page/pageSize/limit, repeated parameter) and details.parameter names the offending parameter (§6, Table 6-1, §8.3); 429 RATE_LIMITED is one per-source-IP budget across all Gateway-routed public endpoints, with Retry-After and RateLimit-* headers (§4.1, Table 6-1, §8.4); Gateway TLS (HTTPS whenever a certificate is configured, always in production; plain HTTP in development) and Gateway 502/404 responses noted (§4.1, §6, §8.1). |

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
  - [4.1 External Interface: Client ↔ Product Search Service (via API Gateway)](#41-external-interface-client-product-search-service-via-api-gateway)
    - [4.1.1 Base Path and Conventions](#411-base-path-and-conventions)
  - [4.2 Internal Interface: Product Search Service ↔ PostgreSQL Database](#42-internal-interface-product-search-service-postgresql-database)
    - [4.2.1 Required Indexing Strategy](#421-required-indexing-strategy)
  - [4.3 Internal Interface: Cart Service ↔ Product Search Service (Product Validation and Pricing)](#43-internal-interface-cart-service-product-search-service-product-validation-and-pricing)
  - [4.4 Interface Note: JWT Verification (Not Applicable to Public Catalog Endpoints)](#44-interface-note-jwt-verification-not-applicable-to-public-catalog-endpoints)
  - [4.5 Internal Interface: Checkout/Order Service → products.inventory_count (Cross-Schema Write)](#45-internal-interface-checkoutorder-service-productsinventorycount-cross-schema-write)
- [5. Data Element Definitions](#5-data-element-definitions)
  - [5.1 Product Summary Representation (Table 5-1)](#51-product-summary-representation-table-5-1)
  - [5.2 Product Detail Representation (Table 5-2)](#52-product-detail-representation-table-5-2)
  - [5.3 Category Entity (Table 5-3)](#53-category-entity-table-5-3)
  - [5.4 Product Image Entity (Table 5-4)](#54-product-image-entity-table-5-4)
  - [5.5 Pagination Envelope (Table 5-5)](#55-pagination-envelope-table-5-5)
- [6. Common Error Response Format and Error Code Catalog](#6-common-error-response-format-and-error-code-catalog)
  - [6.1 Error Code Catalog (Table 6-1)](#61-error-code-catalog-table-6-1)
- [7. Performance and Scalability Interface Considerations](#7-performance-and-scalability-interface-considerations)
- [8. Security Considerations](#8-security-considerations)
  - [8.1 Transport Security](#81-transport-security)
  - [8.2 Absence of Per-Resource Authorization](#82-absence-of-per-resource-authorization)
  - [8.3 Input Validation and Injection Mitigation](#83-input-validation-and-injection-mitigation)
  - [8.4 Rate Limiting](#84-rate-limiting)
- [9. Requirements Traceability Matrix](#9-requirements-traceability-matrix)
- [10. Approval](#10-approval)

# 1. Introduction

## 1.1 Purpose

This Interface Control Document (ICD) defines, in complete and unambiguous detail, every external and internal interface exposed and consumed by the Product Search Service of the FreshCart grocery e-commerce web application. It specifies the request and response contracts, data element formats, protocols, error conditions, and performance-relevant interface constraints governing all product discovery activity in the system — text search, category navigation, multi-criteria filtering, product detail retrieval, pagination, and featured-product display — so that client engineers, backend engineers for dependent microservices (the Cart Service and the Checkout/Order Service), database administrators, and quality assurance engineers can implement, integrate with, and verify the Product Search Service without ambiguity. This document is written to be traceable, interface by interface, to the functional requirements (FR-x.x) of the FreshCart Software Requirements Specification (SRS), the architectural and component-level design of the FreshCart Software Design Document (SDD), and the test cases of the FreshCart Software Test Plan (STP).

This ICD does not redefine functional scope established in the SRS or architectural decisions established in the SDD; it elaborates the interface-level detail — query parameters, payload schemas, headers, status codes, and data formats — that those documents describe at a narrative level but do not fully specify.

## 1.2 Scope

This document covers all interfaces in which the Product Search Service is a party, specifically:

- The external client-facing REST interface exposed through the API Gateway, covering text search with fuzzy matching, hierarchical category browsing, multi-criteria filtering, product detail retrieval, paginated results, and featured-product display (SRS §3.2.2, FR-2.1 through FR-2.10).

- The internal data-persistence interface between the Product Search Service and its dedicated PostgreSQL schema, running within a Docker container, including the searchable index required by FR-2.11 and the performance targets of SRS §3.3 (SDD §2.3, §3.2, §4.2).

- The internal, synchronous interface (PCAT-INT-01) through which another service validates product existence and retrieves current name, pricing, and inventory: the Cart Service uses it when an item is added to, or a quantity is adjusted within, a shopping cart, at guest-cart merge, and again before checkout (FR-3.9) (SDD §3.3, §4.3). Any internal caller holding the internal API key, including the Checkout/Order Service, may use it.

- The direct writes through which the Checkout/Order Service's order-placement transaction decrements products.inventory_count and its order-cancellation transaction restores it (SRS §3.4; SDD §3.3, §3.4).

Interfaces owned exclusively by the Auth Service, Cart Service, or Checkout/Order Service that do not involve the Product Search Service are out of scope for this document and are addressed in their own respective ICDs, where applicable. Product catalog content curation, pricing, and inventory data entry are assumed to be maintained by a separate data-management process outside the scope of the SRS (SRS §2.5) and are therefore also outside the scope of this ICD, which specifies only the interfaces through which that data is read. The visual design of the web client is out of scope, consistent with SRS §3.1.1.

## 1.3 Definitions, Acronyms, and Abbreviations

| **Term** | **Definition** |
|----|----|
| ICD | Interface Control Document |
| SRS | FreshCart Software Requirements Specification, Version 1.2 |
| SDD | FreshCart Software Design Document, Version 1.2 |
| STP | FreshCart Software Test Plan, Version 1.1 |
| SKU | Stock Keeping Unit; a unique identifier for a distinct product |
| Fuzzy Matching | A text-search technique that returns relevant results despite minor misspellings or partial query terms |
| Faceted Filtering | The application of multiple simultaneous filter criteria (e.g., category, price range, brand) to a result set |
| Pagination | The division of a result set into discrete, sequentially requestable pages of a bounded size |
| FR | Functional Requirement, as identified in the SRS |
| NFR | Non-Functional Requirement, as identified in the SRS |
| TC | Test Case identifier, as defined in the STP |
| UUID | Universally Unique Identifier |
| TLS | Transport Layer Security |
| GIN | Generalized Inverted Index; a PostgreSQL index type used here for trigram-based fuzzy text search |

## 1.4 References

- FreshCart Software Requirements Specification (SRS), Version 1.2, October 11, 2026.

- FreshCart Software Design Document (SDD), Version 1.2, conforming to IEEE Std 1016-2009.

- FreshCart Software Test Plan (STP), Version 1.1, conforming to IEEE Std 829-2008, October 11, 2026.

- IEEE Std 1016-2009, IEEE Standard for Information Technology — Systems Design — Software Design Descriptions.

- Express.js Official Documentation, https://expressjs.com/

- PostgreSQL Official Documentation, https://www.postgresql.org/docs/

- PostgreSQL pg_trgm Extension Documentation (trigram similarity and GIN indexing), https://www.postgresql.org/docs/current/pgtrgm.html

- Docker Documentation, https://docs.docker.com/

## 1.5 Document Overview

Section 2 provides an overview of the Product Search Service's interface context. Section 3 summarizes all interfacing entities and the direction of each interface. Section 4 provides the detailed specification of every external and internal interface, including request/response schemas, query parameters, and error conditions. Section 5 defines every data element and structure referenced by those interfaces. Section 6 specifies the common error-response format and the complete Product Search Service error-code catalog. Section 7 addresses the interface-level performance and scalability constraints required to satisfy SRS §3.3. Section 8 addresses interface-level security controls. Section 9 provides a requirements traceability matrix linking each interface to its governing FR(s) and STP test case(s). Section 10 records document approval.

# 2. Interface Overview

The Product Search Service is one of four bounded-context microservices in the FreshCart architecture (SDD §2.1–§2.2), responsible for product discovery: text search with fuzzy matching, hierarchical category navigation, multi-criteria filtering, product detail retrieval, pagination, and featured-product display. It is the sole owner of the Product, Category, and Product_Image entities defined in SRS §3.4 and SDD §3.2. Other services read this data through this service's interfaces; the Checkout/Order Service also writes products.inventory_count directly when an order is placed or cancelled (§4.5, SDD §3.3). In particular, the Cart Service validates product existence and current pricing through this service rather than querying the catalog schema directly (SDD §3.3).

Unlike the Auth Service, the Product Search Service's client-facing endpoints are intentionally unauthenticated: SRS §3.2.2 (FR-2.1) specifies that any user, guest or registered, may search and browse the catalog, so no bearer token is required to invoke the interfaces in §4.1. This has direct interface-design consequences that are noted throughout this document, particularly in §4.4 and §8.

The diagram below (textual, per the conventions of this ICD) summarizes the Product Search Service's interface context:

![PlantUML Diagram](../images/icd-product-search-service/media/image1.png)

```
Web Client (Guest or Registered)
      | HTTPS (TLS 1.2+), JSON — no bearer token required
      v
API Gateway  ---->  Product Search Service  ---->  PostgreSQL ("search" schema, Docker)
                          ^
                          | internal route (X-Internal-Key) — product validation & pricing
                          |
                    Cart Service (or any internal caller)
```

# 3. Interfacing Entities

Table 3-1 summarizes every entity that interfaces with the Product Search Service, the nature of the interface, and the section of this document in which it is fully specified.

| **Interfacing Entity** | **Interface Type** | **Direction (relative to Product Search Service)** | **Specified In** |
|----|----|----|----|
| Web Client (via API Gateway) | External, synchronous REST/JSON over HTTPS; unauthenticated | Inbound | §4.1 |
| PostgreSQL Database ("search" schema, Docker container) | Internal, synchronous, PostgreSQL wire protocol | Outbound | §4.2 |
| Cart Service | Internal, synchronous REST/JSON over the container network, X-Internal-Key header | Inbound (product validation and pricing) | §4.3 |
| Checkout/Order Service | Internal, direct writes within the Checkout order-placement and order-cancellation transactions (no HTTP interface) | Inbound (inventory decrement and restore) | §4.5 |

# 4. Detailed Interface Specifications

## 4.1 External Interface: Client ↔ Product Search Service (via API Gateway)

All endpoints in this section are exposed to the client exclusively through the API Gateway, which routes /api/products and /api/categories to the Product Search Service container's /products and /categories (dropping the /api prefix) over the internal network (SDD §2.3, §4.5.1). The Gateway terminates TLS 1.2+ whenever it is given a certificate and key (TLS_CERT_PATH, TLS_KEY_PATH), as in every production deployment; without them, in development only, it serves plain HTTP (the integration deployment's Gateway is http://localhost:8080). In development the service may also be reached directly on its own port (SDD §2.3). All responses use Content-Type: application/json, per SRS §3.1.4. None of the endpoints in this section require an Authorization header; the API Gateway applies only its general-purpose per-source-IP rate limiting (§6.1, §8.4, RATE_LIMITED) uniformly across guest and authenticated traffic, consistent with FR-2.1's requirement that search and browsing be available to any user. An Authorization header, if a client sends one, is ignored: it is neither verified nor rejected and does not change the result (§4.4).

### 4.1.1 Base Path and Conventions

| **Attribute** | **Value** |
|----|----|
| Base Path | /products, /categories |
| Protocol | HTTPS, TLS 1.2 or higher (SRS §3.1.4) |
| Content-Type | application/json (response); no request body on any endpoint in this section (all inputs are query or path parameters) |
| Character Encoding | UTF-8 |
| Identifier Format | UUID v4, string representation |
| Monetary Format | Decimal string with two fractional digits, e.g. "4.99", in the store's base currency |
| Error Format | See §6 (uniform structured error envelope) |

### PCAT-EXT-01 GET /products — Search, Browse, and Filter Products

| **Attribute** | **Value** |
|----|----|
| Direction | Client → Product Search Service |
| Authentication Required | No |
| Traces To | FR-2.1, FR-2.2, FR-2.3, FR-2.4, FR-2.6, FR-2.7, FR-2.8, FR-2.10; STP TC-SRCH-001, TC-SRCH-002, TC-SRCH-003, TC-SRCH-004, TC-SRCH-005, TC-SRCH-006, TC-SRCH-007, TC-SRCH-009, TC-SRCH-010, TC-SRCH-011, TC-SRCH-013, TC-SRCH-014 |

![PlantUML Diagram](../images/icd-product-search-service/media/image2.png)

Returns a paginated, filterable list of products. When the query parameter is present, results are ranked by relevance against product name and description using fuzzy (trigram-based) matching, so that minor misspellings or partial terms still return relevant results (FR-2.2). Any combination of category, priceMin, priceMax, and brand may be supplied simultaneously and are combined with logical AND (FR-2.4). Results are ordered by the sort parameter (FR-2.10); when sort is omitted, results are ranked by relevance if query is present and ordered by name (ascending) otherwise. Every ordering remains subject to the supplied filters. An empty parameter value (e.g. query=) is treated as absent; a parameter given more than once is rejected with 400 VALIDATION_ERROR.

**Request Headers:**

```
(none required)
```

**Query Parameters:**

| **Parameter** | **Type** | **Description** |
|----|----|----|
| query | string, optional | Free-text search term, matched against product name and description using fuzzy (trigram) matching (FR-2.2). |
| category | UUID, optional | Restricts results to this category and its descendant categories. A well-formed UUID that matches no category is not an error: it returns 200 with an empty items array. |
| priceMin | decimal, optional | Inclusive lower price bound. A non-negative decimal with up to two fractional digits (pattern `^\d+(\.\d{1,2})?$`, e.g. "4", "4.5", "4.99"). |
| priceMax | decimal, optional | Inclusive upper price bound. A non-negative decimal with up to two fractional digits (pattern `^\d+(\.\d{1,2})?$`, e.g. "4", "4.5", "4.99"). |
| brand | string, optional | Exact, case-insensitive brand match. No length limit is imposed on query or brand. |
| sort | string, optional | Result order (FR-2.10): relevance, price_asc, price_desc, name_asc, or name_desc. Default relevance when query is present, otherwise name_asc. relevance is accepted only when query is present. Ties within any order are broken by product id, so pages are stable. |
| page | integer, optional | 1-based page number. Default 1. A page beyond totalPages is not an error: it returns 200 with an empty items array and the envelope totals (Table 5-5). |
| pageSize | integer, optional | Results per page. Default 20, minimum 1, maximum 100. |

**Success Response:**

```json
200 OK
{
  "items": [
    {
      "id": "UUID",
      "sku": "string",
      "name": "string",
      "price": "4.99",
      "brand": "string",
      "primaryImageUrl": "string | null",
      "availability": "IN_STOCK | OUT_OF_STOCK"
    }
  ],
  "page": 1,
  "pageSize": 20,
  "totalItems": 137,
  "totalPages": 7
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | pageSize is outside 1 to 100, page is less than 1, page or pageSize is not an integer, priceMin or priceMax is not a non-negative decimal with up to two fractional digits, priceMin exceeds priceMax (reported against priceMin), category is not a well-formed UUID, sort is not a recognized value (or is relevance without query), or a parameter is given more than once. details.parameter names the offending parameter (§6). |

**Side Effects / Internal Interactions:** None (read-only). See §7 for the performance targets this endpoint must meet under the pagination and filter combinations described above.

### PCAT-EXT-02 GET /products/{productId} — Retrieve Product Detail

| **Attribute**           | **Value**                       |
|-------------------------|---------------------------------|
| Direction               | Client → Product Search Service |
| Authentication Required | No                              |
| Traces To               | FR-2.5; STP TC-SRCH-008         |

![PlantUML Diagram](../images/icd-product-search-service/media/image3.png)

Returns the full detail record for a single product, including name, description, price, brand, zero or more images (Table 5-2), and current availability status, as required by FR-2.5.

**Request Headers:**

```
(none required)
```

**Success Response:**

```json
200 OK
{
  "id": "UUID",
  "sku": "string",
  "name": "string",
  "description": "string",
  "price": "4.99",
  "brand": "string",
  "category": { "id": "UUID", "name": "string" },
  "images": [
    { "id": "UUID", "url": "string", "sortOrder": 0 }
  ],
  "inventoryCount": 42,
  "availability": "IN_STOCK | OUT_OF_STOCK"
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 404 | RESOURCE_NOT_FOUND | No product with the given identifier exists, or productId is not a well-formed UUID (treated as an unknown identifier, §8.3). |

### PCAT-EXT-03 GET /categories — List Categories

| **Attribute**           | **Value**                            |
|-------------------------|--------------------------------------|
| Direction               | Client → Product Search Service      |
| Authentication Required | No                                   |
| Traces To               | FR-2.3; STP TC-SRCH-004, TC-SRCH-005 |

Returns the categories at a given level of the category hierarchy, supporting navigation between parent and child categories (FR-2.3). When parentId is omitted, the top-level (root) categories are returned. Categories are ordered by name, then id.

**Request Headers:**

```
(none required)
```

**Query Parameters:**

| **Parameter** | **Type** | **Description** |
|----|----|----|
| parentId | UUID, optional | Returns the direct children of this category; omit for top-level categories. |

**Success Response:**

```json
200 OK
{
  "categories": [
    {
      "id": "UUID",
      "name": "string",
      "parentCategoryId": "UUID | null",
      "hasSubcategories": true
    }
  ]
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | parentId is not a well-formed UUID, or is given more than once (details.parameter = "parentId"). |
| 404 | RESOURCE_NOT_FOUND | parentId was supplied but does not correspond to an existing category. |

![PlantUML Diagram](../images/icd-product-search-service/media/image4.png)

### PCAT-EXT-04 GET /categories/{categoryId} — Retrieve Category Detail

| **Attribute**           | **Value**                            |
|-------------------------|--------------------------------------|
| Direction               | Client → Product Search Service      |
| Authentication Required | No                                   |
| Traces To               | FR-2.3; STP TC-SRCH-004, TC-SRCH-005 |

Returns a single category together with its immediate subcategories (ordered by name, then id), supporting the child-navigation half of the parent/child browsing requirement in FR-2.3.

**Request Headers:**

```
(none required)
```

**Success Response:**

```json
200 OK
{
  "id": "UUID",
  "name": "string",
  "parentCategoryId": "UUID | null",
  "subcategories": [
    { "id": "UUID", "name": "string" }
  ]
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 404 | RESOURCE_NOT_FOUND | No category with the given identifier exists, or categoryId is not a well-formed UUID (treated as an unknown identifier, §8.3). |

### PCAT-EXT-05 GET /products/featured — List Featured Products

| **Attribute**           | **Value**                       |
|-------------------------|---------------------------------|
| Direction               | Client → Product Search Service |
| Authentication Required | No                              |
| Traces To               | FR-2.9; STP TC-SRCH-012         |

![PlantUML Diagram](../images/icd-product-search-service/media/image5.png)

Returns a curated set of featured products for promotional display, independent of any search query or category/price/brand filter (FR-2.9). The curation source (e.g., a manually maintained flag or promotional list) is an implementation detail of the data-management process referenced in SRS §2.5 and is not defined by this interface. Featured products are ordered by product name, then product id, so the result is stable.

**Request Headers:**

```
(none required)
```

**Query Parameters:**

| **Parameter** | **Type** | **Description** |
|----|----|----|
| limit | integer, optional | Maximum number of featured products to return. Default 10, maximum 50. |

**Success Response:**

```json
200 OK
{
  "items": [
    {
      "id": "UUID",
      "sku": "string",
      "name": "string",
      "price": "4.99",
      "brand": "string",
      "primaryImageUrl": "string | null",
      "availability": "IN_STOCK | OUT_OF_STOCK"
    }
  ]
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 400 | VALIDATION_ERROR | limit exceeds the defined maximum (50), is less than 1, is not an integer, or is given more than once (details.parameter = "limit"). |

## 4.2 Internal Interface: Product Search Service ↔ PostgreSQL Database

The Product Search Service owns a dedicated "search" schema within the shared, Dockerized PostgreSQL instance (SRS §3.4, §3.5; SDD §2.1, §2.3). The schema, its tables, and the indexes of §4.2.1 are created by the service's own versioned up/down migrations (applied versions are tracked in search.schema_migrations); the database-level initialization script provides only extensions such as pg_trgm. Other services use this schema through the REST interfaces of §4.1 and §4.3, apart from the direct inventory writes described in §4.5. The connection is made over TCP using a standard PostgreSQL client library (e.g., node-postgres / pg), with the connection string supplied via the SEARCH_DB_URL environment variable, never hard-coded (SRS §3.5).

| **Table** | **Key Columns** | **Purpose / Notes** |
|----|----|----|
| categories | id (PK, UUID), name, parent_category_id (FK → categories.id, nullable, self-referencing) | Backs PCAT-EXT-03 / PCAT-EXT-04. Self-referencing hierarchy supports parent/child navigation (FR-2.3). |
| products | id (PK, UUID), sku (unique), name, description, price, brand, category_id (FK → categories.id), inventory_count | Backs PCAT-EXT-01 / PCAT-EXT-02 / PCAT-EXT-05, and the internal lookup in §4.3. Indexed per §4.2.1 to support search, filtering, and sorting (FR-2.2, FR-2.4, FR-2.10, FR-2.11). inventory_count is also decremented by the Checkout/Order Service's order-placement transaction and restored by its order-cancellation transaction (§4.5). |
| product_images | id (PK, UUID), product_id (FK → products.id), url, sort_order | Backs the images array in PCAT-EXT-02. A product may have zero or more images (FR-2.5); sort_order determines display order, and the image with the lowest sort_order (ties broken by id) is the primary image surfaced in summary representations (Table 5-1). |

### 4.2.1 Required Indexing Strategy

To satisfy FR-2.11 (a searchable index of product data, updated when product information changes), the fuzzy-search requirement of FR-2.2, the sorting requirement of FR-2.10, and the performance targets of SRS §3.3, the following indexes are required and are created by the service's migrations (§4.2). PostgreSQL maintains them on every insert or update of a product row, so the index always reflects current product data:

- A GIN trigram index (pg_trgm extension) on name and description, enabling similarity-based fuzzy matching for PCAT-EXT-01's query parameter.

- A composite B-tree index on (category_id, price, brand), covering the multi-criteria filter combinations exercised by PCAT-EXT-01 (FR-2.4) without resorting to full-table scans.

- A B-tree index on price, supporting price_asc / price_desc ordering when no category filter is given (FR-2.10).

- A B-tree index on lower(brand), supporting the case-insensitive brand filter (FR-2.4).

- A B-tree index on name, supporting the default name ordering and the name_asc / name_desc sort orders of PCAT-EXT-01 (FR-2.10, SDD §4.2).

- A unique index on sku.

- A B-tree index on product_images(product_id, sort_order), keeping image lookups for PCAT-EXT-02 and primary-image selection for the summary representation (Table 5-1) efficient.

## 4.3 Internal Interface: Cart Service ↔ Product Search Service (Product Validation and Pricing)

Because Cart_Item.product_id is a logical, cross-service reference rather than a database-enforced foreign key (SDD §3.3), the Cart Service confirms product existence and current price by calling the Product Search Service synchronously whenever an item is added to a cart, and confirms current inventory when a quantity is increased (FR-3.1, FR-3.3), when a guest cart is merged at login, and again before checkout (FR-3.9). Per SDD §4.3's design notes, the result of this call is cached as a line-item price snapshot (Cart_Item.unit_price_snapshot) so that subsequent cart-total recalculations (FR-3.4) do not re-query the Product Search Service on every mutation, keeping the 1-second cart-pricing target of SRS §3.3 achievable.

### PCAT-INT-01 GET /internal/products/{productId} — Validate Product and Retrieve Current Price/Inventory (Service-to-Service)

| **Attribute** | **Value** |
|----|----|
| Direction | Internal caller (currently the Cart Service) → Product Search Service |
| Authentication Required | Yes (X-Internal-Key header; see §4.4) |
| Traces To | FR-3.1, FR-3.3, FR-3.4, FR-3.9; STP TC-CART-001, TC-CART-002, TC-CART-003, TC-CART-006, TC-CART-007, TC-CART-015, TC-INT-008 |

![PlantUML Diagram](../images/icd-product-search-service/media/image6.png)

Not exposed through the API Gateway; reachable only over the internal container network. Returns the minimal fields a caller needs to add or adjust a line item: current name and price (to snapshot at add-time, per TC-CART-007), current inventory count (to bound quantity adjustments, FR-3.3), and an existence/availability check.

**Request Headers:**

```
X-Internal-Key: <INTERNAL_API_KEY>
```

**Success Response:**

```json
200 OK
{
  "id": "UUID",
  "sku": "string",
  "name": "string",
  "price": "4.99",
  "inventoryCount": 42,
  "availability": "IN_STOCK | OUT_OF_STOCK"
}
```

**Error Responses:**

| **HTTP Status** | **Error Code** | **Condition** |
|----|----|----|
| 401 | UNAUTHORIZED | The X-Internal-Key header is missing or does not match INTERNAL_API_KEY. |
| 404 | RESOURCE_NOT_FOUND | No product with the given identifier exists, or productId is not a well-formed UUID (treated as an unknown identifier, §8.3); the caller must reject its operation rather than store a reference to a nonexistent product. |

**Side Effects / Internal Interactions:** None (read-only). The caller, not the Product Search Service, is responsible for persisting any snapshot of the returned name and price (for the Cart Service, product_name_snapshot and unit_price_snapshot).

## 4.4 Interface Note: JWT Verification (Not Applicable to Public Catalog Endpoints)

Unlike the Auth Service, Cart Service, and Checkout/Order Service, the Product Search Service's client-facing endpoints (§4.1) intentionally omit the JWT Verification Middleware described in the FreshCart SDD §4.5.2, because FR-2.1 requires that search and category browsing be available to guest and registered users alike, with no per-resource ownership to enforce. The internal endpoint in §4.3 is protected only by the shared X-Internal-Key header described in the FreshCart Auth Service ICD §4.3 (SDD §4.5.2). It needs no end-user token, because the product data it returns is public, and any internal service holding the key may call it. PCAT-INT-01 is therefore key-only: callers send X-Internal-Key and do not forward the customer's Authorization bearer token or X-Cart-Session-Token, and the service ignores either header if present. Conversely, an Authorization header sent to a §4.1 endpoint is ignored (neither verified nor rejected). Because the Product Search Service verifies no customer access token, the SDD §5.4 rule for customer-token failures does not arise here; 401 UNAUTHORIZED is returned only by PCAT-INT-01, for a missing or wrong X-Internal-Key.

## 4.5 Internal Interface: Checkout/Order Service → products.inventory_count (Cross-Schema Write)

SRS §3.4 requires inventory decrement, order creation, payment recording, and cart clearing to commit in one all-or-nothing database transaction. SDD §3.3 therefore has the Checkout/Order Service write this schema directly: inside its order-placement transaction, after payment has been authorized, the Checkout/Order Service decrements products.inventory_count in this schema directly rather than through an HTTP interface. Apart from these inventory writes, no other service writes to this schema.

For each order line, in ascending product_id order (a fixed lock order that prevents deadlocks between concurrent checkouts), the Checkout/Order Service executes UPDATE search.products SET inventory_count = inventory_count − :quantity WHERE id = :productId AND inventory_count \>= :quantity. If any statement updates zero rows, the product is missing or short; the Checkout/Order Service rolls back its whole transaction and returns 409 INSUFFICIENT_INVENTORY (Checkout/Order Service ICD §5.5). Traces to FR-4.13, SRS §3.4; STP TC-DB-002, TC-REL-002.

When an order is cancelled (Checkout/Order Service ICD CHK-INT-01), the Checkout/Order Service restores inventory in the same transaction that records the CANCELLED status, executing UPDATE search.products SET inventory_count = inventory_count + :quantity WHERE id = :productId for each order line, in ascending product_id order. Traces to FR-4.17; STP TC-CHK-022.

# 5. Data Element Definitions

## 5.1 Product Summary Representation (Table 5-1)

Returned in the items array of PCAT-EXT-01 and PCAT-EXT-05. A lightweight projection of the Product entity, intentionally omitting the full description and image list to keep list-page payloads small under the performance targets of §7.

| **Field** | **Type** | **Description** |
|----|----|----|
| id | UUID | Product identifier. |
| sku | string | Stock Keeping Unit, unique across the catalog. |
| name | string | Product display name. |
| price | decimal string | Current unit price, two fractional digits. |
| brand | string | Manufacturer or store brand. |
| primaryImageUrl | string, nullable | URL of the product's image with the lowest sort_order (ties broken by image id), or null if the product has no images. |
| availability | enum | IN_STOCK when inventory_count \> 0, otherwise OUT_OF_STOCK. |

## 5.2 Product Detail Representation (Table 5-2)

Returned by PCAT-EXT-02, satisfying the FR-2.5 requirement for name, description, price, brand, images (zero or more), and availability status.

| **Field** | **Type** | **Description** |
|----|----|----|
| id | UUID | Product identifier. |
| sku | string | Stock Keeping Unit, unique across the catalog. |
| name | string | Product display name. |
| description | string | Full product description. |
| price | decimal string | Current unit price, two fractional digits. |
| brand | string | Manufacturer or store brand. |
| category | object | Embedded { id, name } of the owning category. |
| images | array | Zero or more { id, url, sortOrder } objects, ordered by sortOrder. |
| inventoryCount | integer | Current on-hand inventory count. |
| availability | enum | IN_STOCK when inventoryCount \> 0, otherwise OUT_OF_STOCK. |

## 5.3 Category Entity (Table 5-3)

| **Field** | **Type** | **Constraints / Notes** |
|----|----|----|
| id | UUID | Primary key. |
| name | string | Required; category display name. |
| parent_category_id | UUID, nullable (FK) | Self-references categories.id; null for a top-level (root) category. |

## 5.4 Product Image Entity (Table 5-4)

| **Field** | **Type** | **Constraints / Notes** |
|----|----|----|
| id | UUID | Primary key. |
| product_id | UUID (FK) | References products.id. |
| url | string | Required; location of the image asset. |
| sort_order | integer | Determines display order; the image with the lowest sort_order (ties broken by id) is the primary image for summary representations (Table 5-1). |

## 5.5 Pagination Envelope (Table 5-5)

Wraps the items array returned by PCAT-EXT-01, satisfying FR-2.6, FR-2.7, and FR-2.8.

| **Field** | **Type** | **Description** |
|----|----|----|
| page | integer | The 1-based page number returned, echoing the request (or the default, 1). |
| pageSize | integer | The number of items per page returned, echoing the request (or the default, 20), never exceeding the maximum of 100. |
| totalItems | integer | The total number of items matching the query and filters, across all pages. |
| totalPages | integer | ceil(totalItems / pageSize); 0 when totalItems is 0. A request for a page beyond totalPages (including page 1 when totalPages is 0) returns 200 with an empty items array, not an error. |

# 6. Common Error Response Format and Error Code Catalog

Per SDD §5.4 and NFR §3.6.1, every Product Search Service interface returns errors using the following structured envelope. Internal implementation details (stack traces, raw database error text) are never included in the details object. In addition to the conditions listed in each endpoint's error table, 500 INTERNAL_ERROR and 503 SERVICE_UNAVAILABLE (database unreachable; no change made, retryable) apply to every endpoint, and 429 RATE_LIMITED applies to every public endpoint routed through the API Gateway (PCAT-EXT-01 through PCAT-EXT-05). The details object is always present: for 400 VALIDATION_ERROR it is { "parameter": "<name of the offending query parameter>" }, and for every other error it is empty ({}). Through the Gateway a client may additionally receive the Gateway's own 502 DEPENDENCY_UNAVAILABLE (this service unreachable or not answering within 30 seconds) and 404 RESOURCE_NOT_FOUND for any path the Gateway does not route, including /internal/* (SDD §4.5.1).

```json
{
  "error": {
    "code": "STRING_ERROR_CODE",
    "message": "Human-readable description",
    "details": {}
  }
}
```

## 6.1 Error Code Catalog (Table 6-1)

| **HTTP Status** | **Error Code** | **Meaning** |
|----|----|----|
| 400 | VALIDATION_ERROR | A query parameter failed format or range validation (e.g., pageSize \> 100, priceMin \> priceMax, malformed priceMin/priceMax, malformed category or parentId UUID, parameter repeated); details.parameter names it. |
| 401 | UNAUTHORIZED | A request to the internal endpoint of §4.3 lacked a valid X-Internal-Key header. |
| 404 | RESOURCE_NOT_FOUND | The requested product or category identifier does not exist; a malformed path identifier is treated as nonexistent. |
| 429 | RATE_LIMITED | The client's source IP has exhausted its API Gateway request budget: one budget per source IP, shared across all routed public endpoints of all services (general API Gateway control, applicable to all Product Search Service endpoints routed through the Gateway, i.e. PCAT-EXT-01 through PCAT-EXT-05; §8.4). |
| 500 | INTERNAL_ERROR | An unexpected server-side failure occurred; no implementation detail is disclosed. |
| 503 | SERVICE_UNAVAILABLE | The database is temporarily unreachable; the request made no change and may be retried (STP TC-INT-006). |

# 7. Performance and Scalability Interface Considerations

SRS §3.3 assigns quantitative performance targets to the search and catalog-browsing functions specifically; because these targets are expressed at the level of client-observable interface behavior, they are restated here as binding constraints on the interfaces in §4.1.

| **Constraint** | **Applies To** | **Target** | **Traces To** |
|----|----|----|----|
| Response time | PCAT-EXT-01, PCAT-EXT-02, PCAT-EXT-03, PCAT-EXT-04, PCAT-EXT-05 | At least 95% of requests complete within 500 ms under nominal load, measured at the server. | SRS §3.3; STP TC-PERF-001 |
| Result-set bounding | PCAT-EXT-01, PCAT-EXT-05 | pageSize is capped at 100 (PCAT-EXT-01) and limit at 50 (PCAT-EXT-05) precisely so that an unbounded result set cannot itself become the cause of a response-time violation. | SRS §3.3; STP TC-SRCH-011 |

Meeting these targets at catalog scale is an interface-compliance matter, not merely an implementation detail: a Product Search Service deployment that omits the indexing strategy in §4.2.1 will still satisfy the request/response contracts of §4.1 functionally, but will not satisfy this ICD, since the response-time constraint above is part of the interface specification.

# 8. Security Considerations

## 8.1 Transport Security

The client-facing interfaces in §4.1 require HTTPS with TLS 1.2 or higher, terminated at the API Gateway, and plaintext client connections are rejected there whenever the Gateway is configured with a certificate, as in every production deployment (SRS §3.6.3, STP TC-SEC-003; plain HTTP is permitted in development only, §4.1), notwithstanding that the endpoints in §4.1 do not carry user credentials or personal data. The internal endpoint in §4.3 uses plain HTTP on the internal container network (SDD §5.3).

## 8.2 Absence of Per-Resource Authorization

The endpoints in §4.1 return only public catalog data with no per-user ownership, so no IDOR-style ownership check (as applied in the Auth Service ICD, §7.2) is applicable or performed here. The internal endpoint in §4.3 is restricted to internal callers via the shared X-Internal-Key header, per §4.4; this is an interface-availability control, not a per-resource ownership check, since the product data it returns is also public.

## 8.3 Input Validation and Injection Mitigation

All query and path parameters accepted by §4.1 and §4.3 (query, category, priceMin, priceMax, brand, sort, page, pageSize, limit, parentId, productId, categoryId) are validated server-side against the types and bounds specified in §4.1 and §4.3 before use in any database query. An invalid query parameter returns 400 VALIDATION_ERROR naming the parameter in details.parameter; a path identifier (productId on PCAT-EXT-02 and PCAT-INT-01, categoryId on PCAT-EXT-04) that is not a well-formed UUID is treated as an unknown identifier and returns 404 RESOURCE_NOT_FOUND without querying the database; parameterized queries are used exclusively for all "search" schema access (§4.2), mitigating SQL injection per SRS §3.6.3 and STP TC-SEC-005. This is particularly relevant to the free-text query parameter of PCAT-EXT-01, which is the one field in this service's interfaces most directly derived from arbitrary user input.

## 8.4 Rate Limiting

Because PCAT-EXT-01 through PCAT-EXT-05 require no authentication, they are more exposed to automated scraping or denial-of-service attempts than an authenticated endpoint would be. The API Gateway's general-purpose rate limiting (429 RATE_LIMITED, §6.1) is applied to all of these public endpoints uniformly as the primary mitigation: each source IP has one fixed-window request budget (RATE_LIMIT_MAX, default 100, per RATE_LIMIT_WINDOW_MS, default 60,000 ms) shared across all routed public endpoints of all services, not a separate budget per endpoint. A request over budget receives 429 RATE_LIMITED with a Retry-After header (seconds), and every routed response carries RateLimit-Limit, RateLimit-Remaining, and RateLimit-Reset headers (SDD §4.5.1). PCAT-INT-01 is never routed through the Gateway and is therefore not subject to it.

# 9. Requirements Traceability Matrix

This matrix maps every interface defined in Section 4 to its governing SRS functional requirement(s) and the corresponding STP test case(s), to be maintained as a living artifact through implementation and test execution.

| **Interface ID** | **Endpoint / Component** | **Traces to FR(s)** | **STP Test Case ID(s)** |
|----|----|----|----|
| PCAT-EXT-01 | GET /products | FR-2.1, FR-2.2, FR-2.3, FR-2.4, FR-2.6, FR-2.7, FR-2.8, FR-2.10 | TC-SRCH-001, TC-SRCH-002, TC-SRCH-003, TC-SRCH-004, TC-SRCH-005, TC-SRCH-006, TC-SRCH-007, TC-SRCH-009, TC-SRCH-010, TC-SRCH-011, TC-SRCH-013, TC-SRCH-014 |
| PCAT-EXT-02 | GET /products/{productId} | FR-2.5 | TC-SRCH-008 |
| PCAT-EXT-03 | GET /categories | FR-2.3 | TC-SRCH-004, TC-SRCH-005 |
| PCAT-EXT-04 | GET /categories/{categoryId} | FR-2.3 | TC-SRCH-004, TC-SRCH-005 |
| PCAT-EXT-05 | GET /products/featured | FR-2.9 | TC-SRCH-012 |
| §4.2 | Product Search Service ↔ PostgreSQL | FR-2.11, SRS §3.4 | TC-SRCH-015, TC-SRCH-016, TC-DB-001, TC-PERF-001 |
| PCAT-INT-01 | GET /internal/products/{productId} | FR-3.1, FR-3.3, FR-3.4, FR-3.9 | TC-CART-001, TC-CART-002, TC-CART-003, TC-CART-006, TC-CART-007, TC-CART-015, TC-INT-008 |
| §4.5 | Checkout/Order Service → products.inventory_count (direct write: decrement and restore) | FR-4.13, FR-4.17, SRS §3.4 | TC-CHK-019, TC-CHK-020, TC-CHK-022, TC-DB-002, TC-REL-002 |
| §7 | Performance and Scalability Constraints | SRS §3.3 | TC-SRCH-011, TC-PERF-001 |
| §8.3 | Input Validation / Injection Mitigation | SRS §3.6.3 | TC-SEC-005 |

# 10. Approval

This Interface Control Document requires review and approval by the following stakeholders prior to implementation of any interface described herein.

| **Role**                             | **Name** | **Signature** | **Date** |
|--------------------------------------|----------|---------------|----------|
| Software Architect                   |          |               |          |
| Product Search Service Lead Engineer |          |               |          |
| Cart Service Lead Engineer           |          |               |          |
| Checkout/Order Service Lead Engineer |          |               |          |
| Database Administrator               |          |               |          |
| QA / Test Lead                       |          |               |          |
| Security Lead                        |          |               |          |
