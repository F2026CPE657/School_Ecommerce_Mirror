**Software Requirements Specification**

for

**FreshCart**

*A Grocery E-Commerce Web Application*

Prepared in conformance with IEEE Std 830-1998

Version 1.2

Document Status: Draft

Date: October 11, 2026

## Document Control

| **Version** | **Date** | **Author** | **Description of Change** |
|----|----|----|----|
| 1.2 (amended) | 2026-10-26 | Development Team | Conformance amendments: FR-2.5 product images are zero or more; FR-3.6 guest cart persists until GUEST_CART_TTL_SECONDS (default 86,400 s) of inactivity; §3.4 Carts stores session_token_hash (SHA-256 of the guest session token) and expires_at instead of session_token; §3.4 Cart_Items adds product_name_snapshot. §3.4 Order_Items adds product_name and Payments adds card_brand, card_last4 (aligned with SDD §3.2 and the Checkout ICD). |

## Table of Contents

- [1. Introduction](#1-introduction)
  - [1.1 Purpose](#11-purpose)
  - [1.2 Scope](#12-scope)
  - [1.3 Definitions, Acronyms, and Abbreviations](#13-definitions-acronyms-and-abbreviations)
  - [1.4 References](#14-references)
  - [1.5 Overview](#15-overview)
- [2. General Description](#2-general-description)
  - [2.1 Product Perspective](#21-product-perspective)
  - [2.2 Product Functions](#22-product-functions)
  - [2.3 User Characteristics](#23-user-characteristics)
  - [2.4 General Constraints](#24-general-constraints)
  - [2.5 Assumptions and Dependencies](#25-assumptions-and-dependencies)
- [3. Specific Requirements](#3-specific-requirements)
  - [3.1 External Interface Requirements](#31-external-interface-requirements)
    - [3.1.1 User Interfaces](#311-user-interfaces)
    - [3.1.2 Hardware Interfaces](#312-hardware-interfaces)
    - [3.1.3 Software Interfaces](#313-software-interfaces)
    - [3.1.4 Communications Interfaces](#314-communications-interfaces)
  - [3.2 Functional Requirements](#32-functional-requirements)
    - [3.2.1 User Account Management](#321-user-account-management)
    - [3.2.2 Product Search and Filtering](#322-product-search-and-filtering)
    - [3.2.3 Shopping Cart](#323-shopping-cart)
    - [3.2.4 Orders and Checkout](#324-orders-and-checkout)
  - [3.3 Performance Requirements](#33-performance-requirements)
  - [3.4 Logical Database Requirements](#34-logical-database-requirements)
  - [3.5 Environment Characteristics](#35-environment-characteristics)
  - [3.6 Software System Attributes](#36-software-system-attributes)
    - [3.6.1 Reliability](#361-reliability)
    - [3.6.2 Availability](#362-availability)
    - [3.6.3 Security](#363-security)
    - [3.6.4 Maintainability](#364-maintainability)
    - [3.6.5 Portability](#365-portability)

# 1. Introduction

## 1.1 Purpose

This Software Requirements Specification (SRS) describes the functional and non-functional requirements for FreshCart, a grocery e-commerce web application. It is intended to serve as the authoritative reference for the development, testing, and quality assurance teams responsible for designing and implementing the system, and as a basis for agreement between stakeholders and the development team on the scope of the initial release. This document conforms to the structure and content recommendations of IEEE Std 830-1998, Recommended Practice for Software Requirements Specifications.

The intended audience for this document includes software architects, backend and frontend engineers, database administrators, quality assurance engineers, project managers, and business stakeholders.

## 1.2 Scope

The software product to be produced is FreshCart, a web-based grocery e-commerce platform that allows customers to browse, search, and purchase grocery items online. The system will be implemented as a set of small, independently deployable Node.js/TypeScript microservices — an API Gateway and Auth, Product Search, Cart, and Checkout services — exposing a JSON-based API consumed by a web client. Authentication and authorization will be implemented using JSON Web Tokens (JWT). Persistent data will be stored in a PostgreSQL database server, deployed within Docker, and shared by all services under a schema-per-service ownership model.

The initial release of FreshCart will provide the following capabilities, described in detail in Section 3:

- User account registration, authentication, profile management, and password recovery.

- Product search and category-based browsing with multi-criteria filtering.

- Shopping cart management, including persistence for authenticated users, merging a guest cart at login, and guest checkout.

- A multi-step checkout process encompassing shipping, payment selection, order confirmation, and order tracking, plus order cancellation by support staff.

FreshCart is intended to increase customer convenience in purchasing grocery items, reduce order-processing overhead for the business, and provide a foundation for future enhancements such as loyalty programs, recommendation engines, and mobile applications. Such future enhancements are explicitly out of scope for this release.

## 1.3 Definitions, Acronyms, and Abbreviations

| **Term** | **Definition** |
|----|----|
| SRS | Software Requirements Specification |
| API | Application Programming Interface |
| JWT | JSON Web Token; a compact, URL-safe means of representing claims used for authentication and authorization |
| REST | Representational State Transfer, an architectural style for web APIs |
| CRUD | Create, Read, Update, Delete — the four basic persistence operations |
| SKU | Stock Keeping Unit; a unique identifier for a distinct product |
| Guest User | A user who interacts with the system without an authenticated account |
| Registered User | A user who has created and authenticated an account within the system |
| FR | Functional Requirement |
| NFR | Non-Functional Requirement |
| Docker | A containerization platform used to package and run the PostgreSQL database in an isolated, reproducible environment |
| HTTPS | Hypertext Transfer Protocol Secure |

## 1.4 References

- IEEE Std 830-1998, IEEE Recommended Practice for Software Requirements Specifications.

- Express.js Official Documentation, https://expressjs.com/

- PostgreSQL Official Documentation, https://www.postgresql.org/docs/

- RFC 7519, JSON Web Token (JWT), Internet Engineering Task Force.

- Docker Documentation, https://docs.docker.com/

## 1.5 Overview

The remainder of this document is organized as follows. Section 2 provides a general description of the product, including its context, high-level functions, intended users, constraints, and assumptions. Section 3 presents the specific requirements of the system, including external interfaces, detailed functional requirements grouped by feature area, performance requirements, logical database structure, environment characteristics, and software system quality attributes such as reliability, availability, security, maintainability, and portability.

# 2. General Description

## 2.1 Product Perspective

FreshCart is a new, self-contained software product rather than a component of a larger system. It follows a microservices architecture in which a single API Gateway is the public entry point for all client traffic, routing requests to four backing services — Auth, Product Search, Cart, and Checkout. Each service is a JavaScript/TypeScript application built with the Express framework and runs in its own Docker container, exposing or consuming a RESTful JSON API. Client traffic reaches the Gateway over HTTPS; calls between the Gateway and the services, and between services, use HTTP on the internal Docker network. A web-based frontend client (out of scope for detailed specification in this document) consumes the Gateway's API to present the user interface. All services share a single PostgreSQL database server, running inside Docker, with each service owning its own schema.

Figure 1 (conceptual) below describes the high-level system context:

- Client (Web Browser) ↔ API Gateway (Node.js / Express, JWT-secured) ↔ Auth, Product Search, Cart, and Checkout services ↔ PostgreSQL Database (Docker container, schema-per-service)

- Checkout service ↔ Payment Gateway (a stub in this release; for payment authorization)

- Auth and Checkout services ↔ Email Delivery Service (a stub in this release; for account verification, password reset, and order notification emails)

## 2.2 Product Functions

At a high level, FreshCart provides the following major functions, each elaborated into detailed functional requirements in Section 3.2:

- User Account Management — registration, authentication, profile maintenance, password reset, and order history.

- Product Search and Filtering — text search, category navigation, multi-criteria filtering, and paginated results.

- Shopping Cart — adding, removing, and adjusting items, real-time price calculation, and persistence across sessions.

- Orders and Checkout — a multi-step checkout flow covering shipping, payment, confirmation, order tracking and cancellation, with email notifications.

## 2.3 User Characteristics

| **User Class** | **Description** | **Technical Expertise** |
|----|----|----|
| Guest User | A visitor browsing the catalog or completing a guest checkout without registering an account. | Low — general web/e-commerce familiarity only. |
| Registered Customer | An authenticated user who has created an account, enabling cart persistence, order history, and saved profile information. | Low — general web/e-commerce familiarity only. |
| System Administrator / Support Staff | Personnel responsible for monitoring system health, resolving order or account issues, and maintaining product data (assumed to interact through separate administrative tooling not detailed in this document). | Moderate — familiarity with internal admin tools. |

## 2.4 General Constraints

- The backend must be implemented as Node.js/TypeScript microservices using the Express framework, organized as a single-repository npm workspace.

- Authentication and authorization must be implemented using JSON Web Tokens (JWT), signed with RS256 and issued only by the Auth service; the system shall not rely on server-side session storage for authentication state.

- All persistent application data must be stored in a PostgreSQL relational database.

- The PostgreSQL database must be deployed and run within a Docker container to ensure environment consistency across development, testing, and production.

- All client-server communication must occur over HTTPS to protect credentials and personal data in transit.

- Shipping addresses must be validated locally (for example, with regular expressions); the system must not use an external address-validation service.

- The system must comply with applicable data protection regulations governing the storage of customer personal and payment-related information.

## 2.5 Assumptions and Dependencies

- For this release, the payment gateway is a stub that simulates tokenizing, authorizing, and voiding payments; integration with a real third-party gateway is deferred and will be a drop-in replacement for the stub. FreshCart itself will not store raw payment card numbers.

- For this release, email delivery is a stub that records outgoing transactional emails (registration confirmation, password reset, order notifications) rather than sending them; integration with a real email provider is deferred.

- Product catalog data (descriptions, images, pricing, inventory levels) will be populated and maintained through a data-management process that is outside the scope of this document.

- Users will access FreshCart using modern, JavaScript-enabled web browsers with support for standard web security features.

- Network connectivity between the client, the FreshCart API, and the PostgreSQL database is assumed to be reasonably reliable; the system is not required to function fully offline.

# 3. Specific Requirements

## 3.1 External Interface Requirements

### 3.1.1 User Interfaces

The system shall expose all functionality through a JSON-based REST API to be consumed by a web client. While the visual design of the client is outside the scope of this SRS, the API shall support the following user-facing interaction points:

- Registration and login forms, including input validation feedback.

- A product catalog view supporting search, filter, and pagination controls.

- A shopping cart view supporting item quantity adjustment and removal.

- A multi-step checkout wizard covering address entry, payment selection, and order review.

- An account dashboard displaying profile details and order history.

### 3.1.2 Hardware Interfaces

The system has no direct hardware interface requirements. It is designed to run on standard commodity server hardware or cloud compute instances capable of hosting Node.js processes and Docker containers.

### 3.1.3 Software Interfaces

| **Interface** | **Description** |
|----|----|
| PostgreSQL Database | The system shall interface with a PostgreSQL database instance, running inside a Docker container, using a standard PostgreSQL client library (e.g., node-postgres / pg) over TCP. |
| Payment Gateway API | The system shall interface with a payment gateway to tokenize, authorize, and void customer payments during checkout. In this release the gateway is a stub behind a replaceable adapter interface. |
| Email Delivery Service | The system shall interface with an email delivery service to deliver registration confirmations, password reset links, and order status notifications. In this release the service is a stub behind a replaceable interface. |
| JWT Library | The system shall use a standard JWT library to sign, issue, and verify access and refresh tokens. |

### 3.1.4 Communications Interfaces

All communication between the client and the FreshCart API shall occur using HTTPS with TLS 1.2 or higher. The API shall accept and return data in JSON format (Content-Type: application/json). Authenticated requests shall include a bearer JWT in the HTTP Authorization header.

## 3.2 Functional Requirements

### 3.2.1 User Account Management

**FR-1.1** The system shall allow a guest user to register a new account by providing, at minimum, an email address, a password, and a display name.

**FR-1.2** The system shall validate that a submitted email address is syntactically well-formed.

**FR-1.3** The system shall validate that a submitted email address is not already associated with an existing account.

**FR-1.4** The system shall enforce a password policy at registration: a minimum length, a mix of character types, and the password must not contain the local part of the user's email address (the portion before the @) or the user's display name.

**FR-1.5** Upon successful registration, the system shall send an email-verification message to the provided address.

**FR-1.6** The system shall require a user to verify their email address, via a time-limited verification link or code, before granting full account privileges.

**FR-1.7** The system shall authenticate registered users via email and password.

**FR-1.8** Upon successful authentication, the system shall issue a signed JWT access token.

**FR-1.9** The system shall issue a refresh token at authentication to allow renewal of an expired access token without requiring the user to re-enter credentials.

**FR-1.10** Access tokens shall have a limited, configurable lifetime.

**FR-1.11** Refresh tokens shall have a lifetime longer than that of access tokens, configurable separately.

**FR-1.12** The system shall reject authentication attempts made with invalid credentials.

**FR-1.13** When rejecting an authentication attempt, the system shall return the same response whether the email or the password was incorrect.

**FR-1.14** The system shall lock authentication after three consecutive failed attempts, counted separately per account and per source IP address. The lock applies to the account or source IP address whose count reached three and lasts for a configurable cool-down period.

**FR-1.15** The system shall allow an authenticated user to view and update their profile information, including name and contact details.

**FR-1.16** The system shall allow an authenticated user to view, add, update, and delete saved shipping addresses.

**FR-1.17** The system shall allow a user to request that a password-reset link be sent to their registered email address.

**FR-1.18** The system shall allow a user to set a new password using a time-limited, single-use password-reset token.

**FR-1.19** The system shall maintain a historical record of the orders placed by each registered user.

**FR-1.20** The system shall allow a registered user to retrieve a list of their past orders.

**FR-1.21** The system shall allow a registered user to view the details of any of their past orders.

**FR-1.22** The system shall allow an authenticated user to log out, invalidating the current session's refresh token.

### 3.2.2 Product Search and Filtering

**FR-2.1** The system shall allow any user, guest or registered, to perform a text-based search across product names and descriptions.

**FR-2.2** The search shall support fuzzy matching so that queries containing minor misspellings or partial terms return relevant results.

**FR-2.3** The system shall allow users to browse the product catalog by hierarchical category, including navigation between parent and child categories.

**FR-2.4** The system shall allow users to apply multiple simultaneous filter criteria to search or browse results, including product category, price range, and brand.

**FR-2.5** The system shall provide a product detail view containing, at minimum, product name, description, price, brand, the product's images (zero or more), and current availability status.

**FR-2.6** The system shall paginate search and browse results.

**FR-2.7** The system shall allow the client to request subsequent pages of search or browse results.

**FR-2.8** The system shall allow the client to specify the number of results per page, within a defined limit.

**FR-2.9** The system shall support the display of a curated set of featured products, independent of search or category filters, for promotional purposes.

**FR-2.10** The system shall allow users to sort search and browse results by at least price (ascending and descending) and name, and by relevance for text searches.

**FR-2.11** The system shall maintain a searchable index of product data, updated when product information changes, to support text search, fuzzy matching, and filtering.

### 3.2.3 Shopping Cart

**FR-3.1** The system shall allow a user to add a product, in a specified quantity, to their shopping cart.

**FR-3.2** The system shall allow a user to remove a product entirely from their shopping cart.

**FR-3.3** The system shall allow a user to increase or decrease the quantity of a product already present in their shopping cart, subject to available inventory.

**FR-3.4** The system shall calculate and return, in real time, the line-item and total cart price whenever the cart contents or quantities change, reflecting pricing of the current cart.

**FR-3.5** The system shall persist the cart contents of an authenticated user across sessions and devices, associating them with the user's account.

**FR-3.6** The system shall maintain a temporary cart for guest users, identified by a session token, which shall persist until it has been inactive for a configurable period (GUEST_CART_TTL_SECONDS, default 86,400 seconds).

**FR-3.7** The system shall allow a guest user to complete a purchase without creating a registered account (guest checkout).

**FR-3.8** At the end of a guest checkout, the system shall offer the guest the option to create an account.

**FR-3.9** The system shall validate that all items in a cart remain available in sufficient quantity before allowing the cart to proceed to checkout.

**FR-3.10** The system shall convert a shopping cart into an order upon successful completion of the checkout process described in Section 3.2.4.

**FR-3.11** Upon successful conversion to an order, the system shall clear the originating cart and its line items.

**FR-3.12** When a guest with an active cart logs in, the system shall merge the guest cart's items into the registered user's cart, capping each product's quantity at available inventory, and shall close the guest cart.

### 3.2.4 Orders and Checkout

**FR-4.1** The system shall guide the user through a multi-step checkout process consisting, at minimum, of shipping information, payment selection, and order review/confirmation steps.

**FR-4.2** The system shall collect a shipping address during checkout.

**FR-4.3** The system shall validate that all required shipping address fields are present and match the expected format (for example, using regular expressions) before proceeding.

**FR-4.4** The system shall allow a registered user to select a previously saved address in lieu of entering a new one.

**FR-4.5** The system shall allow the user to select from one or more available payment methods.

**FR-4.6** Selecting a payment method shall tokenize or describe the method without charging it.

**FR-4.7** The system shall authorize payment for the selected method through the payment gateway at order confirmation, before any order data is committed.

**FR-4.8** The system shall void the payment authorization if the order cannot be completed.

**FR-4.9** The system shall present an order summary, including itemized products, quantities, prices, taxes, shipping costs, and the final total, for user confirmation prior to order submission.

**FR-4.10** Upon order confirmation, the system shall create a persistent order record.

**FR-4.11** The system shall assign each order a unique order identifier.

**FR-4.12** Upon order confirmation, the system shall present a confirmation to the user that includes the order identifier.

**FR-4.13** Upon order confirmation, the system shall decrement available inventory for each ordered product.

**FR-4.14** The system shall track the current status of an order (e.g., placed, processing, shipped, delivered, cancelled) and update it as the order progresses.

**FR-4.15** The system shall allow a registered user to view the current status of their order.

**FR-4.16** The system shall send email notifications to the customer upon key order events, including order confirmation and changes in order status.

**FR-4.17** The system shall allow support staff, through administrative tooling, to cancel an order that has not yet shipped. Cancelling an order shall void its payment authorization and return the ordered quantities to available inventory.

## 3.3 Performance Requirements

- Under nominal load, at least 95% of product search and catalog browsing API requests shall complete within 500 milliseconds, measured at the server.

- Cart update operations (add, remove, adjust quantity) shall reflect updated pricing to the client within 1 second under nominal load.

- Checkout submission, excluding external payment-gateway processing time, shall complete server-side processing within 2 seconds under nominal load.

## 3.4 Logical Database Requirements

The system shall use a single PostgreSQL relational database server, running within a Docker container, to persist all application data, with each service owning its own schema. The logical data model shall include, at minimum, the following entities and their key relationships:

| **Entity** | **Key Attributes** | **Notes** |
|----|----|----|
| Users | id, email, password_hash, display_name, email_verified, created_at | One user may have many Addresses, Orders, and one active Cart. |
| Addresses | id, user_id (FK), line1, line2, city, region, postal_code, country | Saved addresses of registered users. A selected saved address is copied into Order_Shipping_Addresses at checkout. |
| Categories | id, name, parent_category_id (FK, nullable) | Self-referencing hierarchy for category navigation. |
| Products | id, sku, name, description, price, brand, category_id (FK), inventory_count | Indexed for text and fuzzy search. |
| Product_Images | id, product_id (FK), url, sort_order | One product may have many images. |
| Carts | id, user_id (nullable, logical reference), session_token_hash (nullable), status, expires_at (nullable), created_at | user_id is null for guest carts, which are identified by a session token; only its SHA-256 hash (session_token_hash) is stored, and expires_at records when an inactive guest cart lapses (FR-3.6). |
| Cart_Items | id, cart_id (FK), product_id (logical reference), quantity, unit_price_snapshot, product_name_snapshot | Composite uniqueness on (cart_id, product_id). Price and product name are captured when the item is added. |
| Orders | id, user_id (nullable, logical reference), shipping_address_id (FK → Order_Shipping_Addresses), contact_email, status, subtotal, tax, shipping_fee, total, created_at | user_id is null for guest-checkout orders. contact_email receives order notifications for both registered and guest orders. |
| Order_Shipping_Addresses | id, line1, line2, city, region, postal_code, country, source_address_id (nullable, logical reference) | Immutable copy of the shipping address used by one order, registered or guest. source_address_id records the saved address it was copied from, if any. Later edits to a saved address do not change it. |
| Order_Items | id, order_id (FK), product_id (logical reference), product_name, quantity, unit_price | Immutable snapshot of price at time of order. |
| Payments | id, order_id (FK), gateway_reference, method, status, amount, card_brand, card_last4 | References the external payment gateway transaction. |

Within a service's own schema, the database shall enforce referential integrity between related entities via foreign-key constraints. References that cross a service boundary (for example, a cart item's or order item's product, or an order's user) shall be stored as identifiers without database foreign keys and checked by the service that writes them. Services shall normally exchange data through internal routes that are not exposed through the API Gateway, but a service may read or write another service's tables directly where that is simpler, for example when the work must happen in a single database transaction. In particular, inventory decrement, order creation, payment recording, and cart clearing shall commit in a single all-or-nothing database transaction. Payment authorization shall occur before that transaction opens, so that the transaction is short and no external call is made while database locks are held; if the transaction fails, the authorization shall be voided.

## 3.5 Environment Characteristics

- Backend runtime: a set of Node.js/TypeScript applications built with the Express framework — an API Gateway and Auth, Product Search, Cart, and Checkout services — organized as a single-repository npm workspace.

- Authentication mechanism: stateless, RS256-signed JWT-based authentication and authorization; the Auth service is the only issuer of tokens, and other services verify tokens independently using Auth's public key.

- Database: a single PostgreSQL server, deployed and operated within a Docker container, shared by all services under a schema-per-service ownership model.

- The application shall be containerizable in its entirety (every service and the database) to support consistent deployment across development, testing, and production environments.

- The system shall expose configuration (database connection strings, the RS256 JWT key pair used to sign and verify tokens, the shared internal API key used on internal routes, the API Gateway's TLS certificate and key, and payment-gateway and email stub settings) via environment variables rather than hard-coded values.

## 3.6 Software System Attributes

### 3.6.1 Reliability

The system shall be designed to handle invalid input, unexpected external service failures (e.g., payment gateway timeouts, email service outages), and internal errors gracefully, returning clear, structured error responses without exposing internal implementation details. Critical operations, including checkout and payment processing, shall be implemented using database transactions to prevent partial or inconsistent state in the event of a failure.

### 3.6.2 Availability

The system shall target a monthly uptime of at least 99.5% for the core catalog-browsing and checkout functions. Planned maintenance windows shall be scheduled during periods of historically low traffic and communicated in advance where feasible.

### 3.6.3 Security

- Authentication and authorization of registered users shall be based on JSON Web Tokens signed with RS256 by the Auth service, the system's sole token issuer; a guest cart is accessed by its session token, and internal routes between services by a shared internal API key, neither of which is a JWT; other services shall verify tokens independently using the corresponding public key rather than calling back to Auth. Tokens shall have a limited expiration and be renewable via a refresh-token mechanism.

- Passwords shall never be stored in plain text; the system shall store only a salted cryptographic hash of each user's password.

- All traffic between clients and the API shall be encrypted using HTTPS/TLS.

- The system shall not receive or store full payment card numbers or card security codes; payment card data shall be handled exclusively by the payment gateway integration (a stub in this release). The only card details the system may persist are the card brand and the last four digits, for display in order summaries and order history.

- The system shall validate and sanitize all user-supplied input on the server side to mitigate injection attacks (e.g., SQL injection, cross-site scripting).

- Access to another user's cart, profile, orders, or addresses shall be denied regardless of the requester's authentication state, except for the resource owner.

### 3.6.4 Maintainability

Each service shall be organized into clearly separated layers (routing, controllers/business logic, data access) to facilitate independent modification and testing. Code shared across services (database connection handling, health checks, error handling, startup) shall be factored into a common library rather than duplicated per service. Database schema changes shall be managed through versioned migration scripts. The codebase shall follow a consistent style guide and include automated tests covering core functional requirements to support safe, incremental changes.

### 3.6.5 Portability

Because each service is implemented in TypeScript on Node.js and is packaged as its own Docker container, the system shall be portable across any host operating system or cloud provider capable of running Node.js processes and Docker containers, without requiring source-level changes. Environment-specific configuration shall be isolated to environment variables and container orchestration definitions rather than application code.
