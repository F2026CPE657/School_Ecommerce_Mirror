**Software Test Plan**

*for*

**FreshCart**

A Grocery E-Commerce Web Application

Prepared in conformance with IEEE Std 829-2008

Traceable to: FreshCart SRS v1.2, FreshCart SDD v1.2, and the FreshCart Auth, Product Search, Cart, and Checkout/Order Service ICDs v1.2

**Version 1.1**

Document Status: Draft

Date: October 11, 2026

# Document Control

| **Version** | **Date** | **Author** | **Description of Change** |
|----|----|----|----|
| 1.0 | 2026-09-07 | Quality Assurance / Test Team | Initial draft, derived from FreshCart SRS v1.0. |
| 1.1 | 2026-10-11 | Quality Assurance / Test Team | Re-baselined on SRS v1.2, SDD v1.2, and ICDs v1.2: microservices architecture with payment and email stubs; address validation and the 500-user / 100,000-SKU targets removed; test cases rewritten and renumbered so every FR has at least one test case (seven for the FR-1.4 password policy); new interface, database, performance, security, reliability, maintainability, and portability test cases; traceability matrix regenerated. |
| 1.1 (amended) | 2026-10-26 | Development Team | Conformance amendments: Gateway test item and risk/assumption text describe routing, TLS, and rate limiting as built (§2, §9.2, §12); TC-SRCH-008 images are zero or more, malformed id 404; TC-SRCH-010 page beyond totalPages returns 200 with an empty list; TC-CART-004 expects 200 with the updated cart (no longer 204); TC-CHK-006 guest savedAddressId → 400 VALIDATION_ERROR; TC-CHK-016 failed attempts are not stored for replay; TC-CHK-021 CHK-INT-01 200 body, 409 INVALID_STATUS_TRANSITION, 400 VALIDATION_ERROR for other targets incl. PLACED; TC-INT-005 shared RS256 verifier (non-RS256/wrong issuer rejected); TC-INT-007 aggregation at GET /health/services, Gateway /ready independent of the database; TC-INT-008 404 through the Gateway, 401 UNAUTHORIZED on missing/wrong X-Internal-Key, PCAT-INT-01 and CHK-INT-01 key-only. Stage E: §9.1 client-facing tests run through the Gateway at http://localhost:8080 (routing is built) and TLS test cases require a configured certificate (npm run certs:generate). |

## Table of Contents

- [1. Introduction](#1-introduction)
  - [1.1 Purpose](#11-purpose)
  - [1.2 Scope](#12-scope)
  - [1.3 Definitions, Acronyms, and Abbreviations](#13-definitions-acronyms-and-abbreviations)
  - [1.4 References](#14-references)
- [2. Test Items](#2-test-items)
- [3. Features to be Tested](#3-features-to-be-tested)
- [4. Features Not to be Tested](#4-features-not-to-be-tested)
- [5. Approach](#5-approach)
  - [5.1 Test Levels](#51-test-levels)
  - [5.2 Test Types and Techniques](#52-test-types-and-techniques)
  - [5.3 Tools](#53-tools)
- [6. Item Pass/Fail Criteria](#6-item-passfail-criteria)
- [7. Suspension Criteria and Resumption Requirements](#7-suspension-criteria-and-resumption-requirements)
  - [7.1 Suspension Criteria](#71-suspension-criteria)
  - [7.2 Resumption Requirements](#72-resumption-requirements)
- [8. Test Deliverables](#8-test-deliverables)
- [9. Test Environment](#9-test-environment)
  - [9.1 Software / Infrastructure](#91-software-infrastructure)
  - [9.2 Constraints and Assumptions](#92-constraints-and-assumptions)
- [10. Test Schedule](#10-test-schedule)
- [11. Roles and Responsibilities](#11-roles-and-responsibilities)
- [12. Risks and Contingencies](#12-risks-and-contingencies)
- [13. Test Case Specifications](#13-test-case-specifications)
  - [13.1 User Account Management (traces to SRS §3.2.1)](#131-user-account-management-traces-to-srs-321)
  - [13.2 Product Search and Filtering (traces to SRS §3.2.2)](#132-product-search-and-filtering-traces-to-srs-322)
  - [13.3 Shopping Cart (traces to SRS §3.2.3)](#133-shopping-cart-traces-to-srs-323)
  - [13.4 Orders and Checkout (traces to SRS §3.2.4)](#134-orders-and-checkout-traces-to-srs-324)
  - [13.5 External and Inter-Service Interfaces (traces to SRS §3.1.3, §3.1.4, §2.5; ICDs)](#135-external-and-inter-service-interfaces-traces-to-srs-313-314-25-icds)
  - [13.6 Logical Database Requirements (traces to SRS §3.4)](#136-logical-database-requirements-traces-to-srs-34)
  - [13.7 Performance Requirements (traces to SRS §3.3)](#137-performance-requirements-traces-to-srs-33)
  - [13.8 Security (traces to SRS §3.6.3)](#138-security-traces-to-srs-363)
  - [13.9 Reliability (traces to SRS §3.6.1)](#139-reliability-traces-to-srs-361)
  - [13.10 Availability (traces to SRS §3.6.2)](#1310-availability-traces-to-srs-362)
  - [13.11 Maintainability (traces to SRS §3.6.4)](#1311-maintainability-traces-to-srs-364)
  - [13.12 Portability (traces to SRS §3.6.5)](#1312-portability-traces-to-srs-365)
- [14. Requirements Traceability Matrix](#14-requirements-traceability-matrix)
- [15. Approval](#15-approval)

# 1. Introduction

## 1.1 Purpose

This Software Test Plan (STP) defines the scope, approach, resources, and schedule of the testing activities to be performed for FreshCart, a grocery e-commerce web application. Its purpose is to verify that the implemented system satisfies the functional and non-functional requirements defined in the FreshCart Software Requirements Specification (SRS), Version 1.2, as designed in the Software Design Document (SDD) v1.2 and the four Interface Control Documents (ICDs) v1.2, and to provide objective evidence of that conformance prior to release. This document conforms to the structure and content recommendations of IEEE Std 829-2008, IEEE Standard for Software and System Test Documentation, and is written to be traceable, requirement by requirement, to the FreshCart SRS.

The intended audience for this document includes the QA/test team, backend and frontend engineers, database administrators, DevOps/release engineering, project management, and business stakeholders responsible for release sign-off.

## 1.2 Scope

This STP covers verification of the FreshCart backend: the API Gateway and the Auth, Product Search, Cart, and Checkout/Order services (Node.js/TypeScript with Express, each in its own Docker container), their RS256 JWT-based authentication and authorization, the interfaces between them as specified in the four ICDs, the PostgreSQL data layer (one server in Docker, one schema per service), and the payment-gateway and email-delivery integrations, which are stubs in this release (SRS §2.5). Testing addresses the four functional areas defined in SRS Section 3.2 (User Account Management, Product Search and Filtering, Shopping Cart, and Orders and Checkout), together with the non-functional requirements defined in SRS Sections 3.3 through 3.6 (performance, database integrity, reliability, availability, security, maintainability, and portability).

Testing is performed primarily at the API/service level, since the SRS (Section 3.1.1) places visual client design outside the scope of the requirements. Where a web client exists, its integration with the API is smoke-tested but its visual/UX design is not a subject of this plan.

## 1.3 Definitions, Acronyms, and Abbreviations

| **Term** | **Definition** |
|----|----|
| STP | Software Test Plan |
| SRS | Software Requirements Specification (FreshCart, v1.2) |
| SDD | Software Design Document (FreshCart, v1.2) |
| ICD | Interface Control Document; one each for the Auth, Product Search, Cart, and Checkout/Order services (v1.2) |
| API Gateway | The single public entry point that routes client requests to the four domain services (SDD §4.5.1) |
| FR | Functional Requirement, as identified in the SRS |
| NFR | Non-Functional Requirement, as identified in the SRS |
| TC | Test Case |
| SUT | System Under Test — the FreshCart API, data layer, and its integration adapters |
| API | Application Programming Interface |
| JWT | JSON Web Token |
| CI/CD | Continuous Integration / Continuous Delivery |
| UAT | User Acceptance Testing |
| IDOR | Insecure Direct Object Reference — an authorization vulnerability class |
| Stub | A stand-in for an external service (payment gateway, email delivery) that simulates its behavior behind the same adapter interface and records the calls it receives (SRS §2.5) |
| Smoke Test | A shallow, broad test confirming the build is stable enough for further testing |
| Regression Test | Re-execution of existing tests to confirm that recent changes have not broken previously working functionality |
| Entry / Exit Criteria | The conditions that must be satisfied before a test phase may begin / be declared complete |

## 1.4 References

- FreshCart Software Requirements Specification (SRS), Version 1.2, Draft, dated October 11, 2026.

- FreshCart Auth Service, Product Search Service, Cart Service, and Checkout/Order Service ICDs, Version 1.2, dated October 11, 2026.

- FreshCart Software Design Document (SDD), Version 1.2, dated October 11, 2026.

- IEEE Std 829-2008, IEEE Standard for Software and System Test Documentation.

- IEEE Std 830-1998, IEEE Recommended Practice for Software Requirements Specifications (referenced by the FreshCart SRS).

- Express.js Official Documentation, https://expressjs.com/

- PostgreSQL Official Documentation, https://www.postgresql.org/docs/

- RFC 7519, JSON Web Token (JWT), Internet Engineering Task Force.

- Docker Documentation, https://docs.docker.com/

- Payment-gateway and email-delivery stub documentation (adapter contracts in Checkout/Order Service ICD §5.6 and §5.8 and Auth Service ICD §4.4); documentation of the real providers that replace the stubs is deferred per SRS §2.5.

# 2. Test Items

The following items, all derived from the FreshCart SRS, constitute the objects under test in this plan:

- API Gateway: request routing, TLS termination, per-IP rate limiting, and aggregated health reporting (GET /health/services) — SDD §4.5.1.

- Auth Service: registration, verification, login, lockout, token issuance and refresh, logout, password reset, profile, and saved addresses — SRS §3.2.1; Auth Service ICD.

- Product Search Service: search, fuzzy matching, category browsing, filtering, sorting, product detail, pagination, featured products, and indexing — SRS §3.2.2; Product Search Service ICD.

- Cart Service: guest and authenticated carts, guest-cart merge, real-time pricing, and pre-checkout validation — SRS §3.2.3; Cart Service ICD.

- Checkout/Order Service: multi-step checkout, payment authorization and void, order placement, order history, status tracking, and cancellation — SRS §3.2.4; Checkout/Order Service ICD.

- Internal service-to-service interfaces (AUTH-INT-01, CART-INT-01, CART-INT-02, PCAT-INT-01, CHK-INT-01) and the shared JWT verification and X-Internal-Key libraries — SDD §3.3, §4.5.2.

- PostgreSQL data layer: one schema per service, migrations, and the direct cross-schema writes made by Checkout's order-placement and order-cancellation transactions — SRS §3.4, §3.5; SDD §3.3, §3.4.

- Payment Integration Adapter and Notification Component, exercised against the payment-gateway and email stubs — SRS §2.5, §3.1.3.

- Shared library (packages/shared) and container configuration used to run every service consistently — SRS §3.5, §3.6.4.

- Web client, limited to its contract-level integration with the API (visual design excluded per SRS §3.1.1).

# 3. Features to be Tested

All 62 functional requirements in SRS Section 3.2 (User Account Management FR-1.1 – FR-1.22, Product Search and Filtering FR-2.1 – FR-2.11, Shopping Cart FR-3.1 – FR-3.12, and Orders and Checkout FR-4.1 – FR-4.17) are in scope, as are the non-functional requirements in SRS Sections 3.3 (Performance), 3.4 (Logical Database Requirements), 3.5 (Environment Characteristics), 3.6.1 (Reliability), 3.6.2 (Availability), 3.6.3 (Security), 3.6.4 (Maintainability), and 3.6.5 (Portability). Every interface specified in the four ICDs, including the internal service-to-service interfaces, and the external interfaces of SRS §3.1.3 and §3.1.4 (payment gateway and email delivery stubs, JWT library, PostgreSQL) are also in scope. Full detail, including individual test case identifiers, is provided in Section 13 (Test Case Specifications) and Section 14 (Requirements Traceability Matrix).

# 4. Features Not to be Tested

The following are explicitly excluded from this test plan, consistent with the stated scope of the SRS:

- Visual design, layout, and usability of the web client — SRS §3.1.1 places this outside the SRS's scope; only the client's use of the documented API contract is smoke-tested.

- Administrative tooling used by System Administrator / Support Staff — SRS §2.3 notes this is separate tooling not detailed in the SRS. The order-status route that this tooling calls (Checkout/Order Service ICD CHK-INT-01) is tested directly.

- Future enhancements referenced as explicitly out of scope for this release: loyalty programs, recommendation engines, and mobile applications — SRS §1.2. Only the web client is in scope.

- Real third-party payment-gateway and email providers, which are deferred in this release (SRS §2.5); only the stubs behind the Payment Integration Adapter and Notification Component are tested, at the adapter boundary. No external address-validation service is used (SRS §2.4, FR-4.3), so none is tested.

- Product catalog content curation and pricing/inventory data entry, which SRS §2.5 assumes is maintained by a separate data-management process.

# 5. Approach

## 5.1 Test Levels

- Unit Testing — performed by developers against individual modules (controllers, services, data-access objects) as part of the development workflow and CI pipeline; not detailed as individual test cases in this plan but required as an entry criterion for integration testing.

- Integration Testing — verifies interaction between services over their ICD-defined internal interfaces, between each service and its PostgreSQL schema, and between the adapters and the payment-gateway and email stubs.

- System Testing — verifies complete, end-to-end business flows (registration through order fulfillment) against the deployed, containerized FreshCart stack (npm run integrate).

- Non-Functional Testing — dedicated performance/load, security, reliability, and portability testing as specified in Sections 3.3 and 3.6 of the SRS.

- Regression Testing — re-execution of the applicable subset of the test suite after each code change, automated within CI/CD where practical.

- User Acceptance Testing (UAT) — a representative subset of end-to-end scenarios executed with, or on behalf of, business stakeholders prior to release sign-off.

## 5.2 Test Types and Techniques

- Functional (black-box) testing of API endpoints against the request/response contracts in the four ICDs, including positive, negative, and boundary cases, and contract tests on every internal interface.

- Security testing, including authentication/authorization checks, IDOR checks, input-sanitization/injection testing, and TLS configuration checks.

- Performance and load testing against the quantitative targets in SRS §3.3, using synthetic load-generation tools at a defined nominal load against a staging environment sized to represent production.

- Database integrity testing, verifying constraints, referential integrity, and transactional atomicity described in SRS §3.4.

- Integration testing against the payment-gateway and email stubs, configured to simulate approvals, declines, timeouts, lost responses, and outages on demand.

- Reliability and fault-injection testing, simulating gateway and email timeouts and outages, an unreachable dependent service, and database connectivity loss to confirm graceful degradation.

- Portability testing, validating that every service container and the database build and run unmodified across at least two distinct host environments.

## 5.3 Tools

- API test automation and assertions: an HTTP-level test framework (e.g., a Node.js test runner with a REST client library).

- Load/performance testing: a load-generation tool capable of generating the defined nominal load and measuring server-side response-time percentiles.

- Static analysis / dependency scanning and a web-application security scanner for the security test subset.

- Database verification via direct SQL queries and migration-tool dry-runs against a disposable, containerized PostgreSQL instance.

- CI/CD pipeline integration for automated regression execution on each build.

# 6. Item Pass/Fail Criteria

An individual test case is marked Pass when the observed result matches its documented expected result with no deviation that affects correctness, security, or data integrity. A test case is marked Fail when the actual result differs from the expected result, an unhandled error occurs, or a non-functional target (e.g., a response-time threshold in SRS §3.3) is not met.

A feature area (e.g., Shopping Cart, Checkout) is considered ready for release when: all High-priority test cases mapped to it in Section 14 pass; no open defect of Critical or High severity remains against it; and any Medium/Low-priority failures have a documented, stakeholder-accepted resolution plan. The system as a whole is considered ready for release when this criterion is met for every feature area in Section 3, all security test cases in Section 13.8 pass, and the performance targets in Section 13.7 are met in the staging environment.

# 7. Suspension Criteria and Resumption Requirements

## 7.1 Suspension Criteria

- A Critical-severity defect blocks execution of a substantial portion of the remaining planned test cases (e.g., the authentication module fails to issue valid tokens, blocking all authenticated-flow testing).

- The test environment (a service container, the database, or a stub) becomes unavailable or unstable for an extended period.

- A build fails smoke testing, indicating it is not stable enough for further test execution.

## 7.2 Resumption Requirements

- The blocking defect has been fixed and verified in a new build, or the unavailable environment/service has been restored.

- A smoke-test pass confirms the core registration, login, catalog-browse, cart, and checkout flows are operational before resuming full test execution.

- The test lead has recorded the suspension, cause, and resumption in the test log referenced in Section 8.

# 8. Test Deliverables

- This Software Test Plan document.

- Detailed test case specifications and test scripts/automation code (Section 13 of this document provides the baseline specifications; executable scripts are maintained in the project's repository).

- Test data sets and fixtures.

- Defect reports, tracked in the project's issue tracker and cross-referenced to affected test case IDs.

- Test execution logs and a Test Summary Report, produced at the end of each test cycle, summarizing pass/fail counts, open defects, and residual risk against the criteria in Section 6.

- The Requirements Traceability Matrix (Section 14 of this document), maintained and updated through release.

# 9. Test Environment

## 9.1 Software / Infrastructure

- Every FreshCart service (API Gateway, Auth, Product Search, Cart, Checkout/Order) in its own container built from the shared Dockerfile, plus the PostgreSQL container, started by npm run integrate against a freshly initialized database (SDD §2.3). The Gateway routes every client-facing endpoint, so client-facing and end-to-end tests run through it at http://localhost:8080 (plain HTTP unless TLS_CERT_PATH and TLS_KEY_PATH are set; SDD §4.5.1); service-level tests may also call each service directly on its own development port.

- A dedicated staging environment, network-isolated from production, sized to be representative of production for SRS §3.3 performance testing.

- Payment-gateway and email stubs with test controls for injecting declines, timeouts, lost responses, and outages, and for inspecting the calls and messages they recorded; all configuration, including per-developer signing keys (npm run keys:generate), is supplied via environment variables per SRS §3.5, never hard-coded.

- HTTPS/TLS termination configured consistently with the production communications interface (SRS §3.1.4): the Gateway serves TLS 1.2+ when given a certificate (a self-signed one from npm run certs:generate in test environments); TLS-dependent test cases (e.g., TC-SEC-003) require it to be configured.

- Test data management tooling capable of generating and resetting a synthetic catalog large enough to exercise category hierarchies, multi-criteria filtering, sorting, and pagination across many pages.

## 9.2 Constraints and Assumptions

- The payment-gateway and email stubs approximate, but do not replicate, the behavior of the real providers that will replace them (SRS §2.5); integration tests must be repeated against each real provider when it is introduced.

- The staging environment's compute resources are assumed to be representative of production for the purpose of the performance targets in SRS §3.3; if staging capacity differs materially, performance results will be scaled and documented accordingly.

- Client-facing results obtained by calling services directly on their development ports must be re-confirmed through the Gateway, which routes every client-facing endpoint (SDD §4.5.1); extended environment outages are handled per the suspension criteria in Section 7.

# 10. Test Schedule

Dates are not fixed in this draft pending confirmation of the overall project schedule; the phases below are sequenced by dependency and should be mapped to calendar dates once development milestones are confirmed.

| **Phase** | **Entry Criteria** | **Primary Activities** | **Exit Criteria** |
|----|----|----|----|
| Test Planning & Design | SRS v1.2, SDD v1.2, and ICDs v1.2 approved | Author this STP; draft detailed test cases; provision environments and configure the stubs | STP and test cases reviewed and approved |
| Unit & Integration Testing | Feature branches pass unit tests in CI | Execute integration and interface test cases (Sections 13.1–13.6) against the integration build | No Critical/High defects open on tested modules |
| System Testing | Integration testing exit criteria met | Execute end-to-end functional test cases across all four feature areas (Sections 13.1–13.4) | All High-priority functional test cases pass |
| Non-Functional Testing | System testing exit criteria met | Execute performance, security, reliability, availability, maintainability, and portability test cases (Sections 13.7–13.12) | Performance targets met; no open Critical/High security findings |
| Regression Testing | Any code change after system testing begins | Re-run affected subset of the automated suite via CI/CD | Regression suite passes on the release candidate build |
| User Acceptance Testing | Non-functional testing exit criteria met | Stakeholders execute representative end-to-end business scenarios | Stakeholder sign-off obtained |
| Release Readiness Review | UAT sign-off obtained | Review Test Summary Report and Traceability Matrix against Section 6 criteria | Formal release approval recorded |

# 11. Roles and Responsibilities

| **Role** | **Responsibilities** |
|----|----|
| Test Lead / QA Manager | Owns this STP, plans and sequences test cycles, tracks exit criteria, and produces the Test Summary Report. |
| QA Engineers | Design and execute the detailed test cases in Section 13, log defects, and maintain the traceability matrix. |
| Backend / API Developers | Implement unit tests, fix defects, and support integration testing of the modules they own. |
| Database Administrator | Supports database integrity testing (Section 13.6), validates migrations, and supports performance tuning. |
| DevOps / Release Engineering | Provisions and maintains the containerized test/staging environments and CI/CD pipeline integration. |
| Service Lead Engineers (Auth, Product Search, Cart, Checkout/Order) | Own the ICD interfaces of their service, support contract testing, and resolve interface defects. |
| Security Tester | Executes the security test cases in Section 13.8 and coordinates any external penetration testing. |
| Product Owner / Business Stakeholders | Defines UAT scenarios, participates in UAT, and grants release sign-off. |

# 12. Risks and Contingencies

| **Risk** | **Likelihood** | **Impact** | **Mitigation / Contingency** |
|----|----|----|----|
| The payment-gateway and email stubs behave differently from the real providers that later replace them. | Medium | High | Keep stub behavior aligned with the adapter contracts in the ICDs; re-run the integration subset (Section 13.5) against each real provider before it is enabled. |
| Staging environment does not accurately represent production capacity, skewing performance results (SRS §3.3). | Medium | Medium | Document environment sizing differences; scale results proportionally; re-validate key performance tests against production-equivalent infrastructure before final sign-off. |
| Client-facing tests run directly against a service bypass Gateway behavior (routing, header forwarding, TLS, rate limiting) and may miss defects in it (SDD §4.5.1). | Medium | Medium | Parameterize the base URL and run the full functional suite through the Gateway as well as directly against each service. |
| Schedule compression reduces available time for non-functional (security/performance) testing. | Medium | High | Treat security and performance test cases as fixed-priority exit criteria (Section 6) that cannot be waived without documented stakeholder risk acceptance. |

# 13. Test Case Specifications

This section defines the baseline test cases used to verify each SRS requirement. Each test case is identified by a unique ID, the SRS requirement(s) it traces to, its objective, its test type, and its priority. Detailed step-by-step procedures, preconditions, and test data for each case are maintained in the project's test-case management system / automation repository, keyed by the Test Case ID shown here.

## 13.1 User Account Management (traces to SRS §3.2.1)

Verifies registration, the password policy, email verification, authentication, token lifetimes, lockout, logout, password reset, profile and saved-address management, and order history.

| **TC ID** | **Traces to** | **Objective** | **Test Type** | **Priority** |
|----|----|----|----|----|
| TC-ACC-001 | FR-1.1 | Verify a guest user can register by supplying email, password, and display name, and that the account is created unverified (201, emailVerified = false). | Functional | High |
| TC-ACC-002 | FR-1.1 | Verify registration is rejected with 400 VALIDATION_ERROR when email, password, or display name is missing, or the display name is outside 1–100 characters. | Functional / Negative | High |
| TC-ACC-003 | FR-1.2 | Verify syntactically malformed email addresses are rejected at registration with 400 VALIDATION_ERROR. | Functional / Negative | Medium |
| TC-ACC-004 | FR-1.3 | Verify registration with an email already on file is rejected with 409 EMAIL_ALREADY_EXISTS. | Functional / Negative | High |
| TC-ACC-005 | FR-1.4 | Password policy (Auth ICD Table 5-3), minimum length: a 7-character password is rejected and an otherwise valid 8-character password is accepted. | Functional / Boundary | High |
| TC-ACC-006 | FR-1.4 | Password policy: a password with no uppercase letter is rejected. | Functional / Negative | High |
| TC-ACC-007 | FR-1.4 | Password policy: a password with no lowercase letter is rejected. | Functional / Negative | High |
| TC-ACC-008 | FR-1.4 | Password policy: a password with no numeral is rejected. | Functional / Negative | High |
| TC-ACC-009 | FR-1.4 | Password policy: a password with no symbol is rejected. | Functional / Negative | High |
| TC-ACC-010 | FR-1.4 | Password policy: a password containing the local part of the user's email address (before the @) is rejected, including when the case differs. | Functional / Negative | High |
| TC-ACC-011 | FR-1.4 | Password policy: a password containing the user's display name is rejected, including when the case differs. | Functional / Negative | High |
| TC-ACC-012 | FR-1.5 | Verify a verification email carrying a time-limited token is dispatched to the registered address after successful registration (recorded by the email stub). | Integration | High |
| TC-ACC-013 | FR-1.6 | Verify that until POST /auth/verify succeeds, GET /auth/profile and PUT /auth/profile return 403 EMAIL_NOT_VERIFIED for the account, and that after verification both succeed and emailVerified is true. | Functional | High |
| TC-ACC-014 | FR-1.6 | Verify an expired or already-used verification token returns 410 ONE_TIME_TOKEN_EXPIRED and a malformed or unknown token returns 400 ONE_TIME_TOKEN_INVALID. | Functional / Negative | Medium |
| TC-ACC-015 | FR-1.7 | Verify a registered user can authenticate with a valid email and password (200 OK). | Functional | High |
| TC-ACC-016 | FR-1.8 | Verify successful authentication issues an RS256-signed access token whose claims match Auth ICD Table 5-1 (sub, email, email_verified, token_type = "access", iat, exp, jti, iss). | Functional / Security | High |
| TC-ACC-017 | FR-1.9 | Verify a refresh token is issued at login and that POST /auth/refresh returns a new access token without re-entering credentials. | Functional | High |
| TC-ACC-018 | FR-1.10 | Verify the access token is rejected with 401 TOKEN_EXPIRED after its lifetime (default 900 s), and that changing the lifetime through its environment variable takes effect. | Functional / Boundary | High |
| TC-ACC-019 | FR-1.11 | Verify the refresh token lifetime (default 7 days) exceeds the access token lifetime, is configured separately, and that an expired refresh token returns 401 TOKEN_EXPIRED. | Functional / Boundary | Medium |
| TC-ACC-020 | FR-1.12 | Verify authentication is rejected with 401 INVALID_CREDENTIALS for a wrong password and for an unknown email. | Functional / Negative | High |
| TC-ACC-021 | FR-1.13 | Verify the rejection for an unknown email and for a wrong password are identical in status, error code, message, and body, with no measurable timing difference. | Security | High |
| TC-ACC-022 | FR-1.14 | Verify three consecutive failures against one account (from different source IPs) return 423 ACCOUNT_LOCKED, that the correct password is also refused during the cool-down, and that login succeeds after it. | Security | High |
| TC-ACC-023 | FR-1.14 | Verify three consecutive failures from one source IP (across different accounts) lock that IP only, that other IPs are unaffected, and that a successful login resets the counters. | Security | High |
| TC-ACC-024 | FR-1.15 | Verify an authenticated user can view and update their display name and contact phone, and that the email address cannot be changed through PUT /auth/profile. | Functional | Medium |
| TC-ACC-025 | FR-1.15 | Verify a malformed profile field is rejected with 400 VALIDATION_ERROR and the profile is unchanged. | Functional / Negative | Low |
| TC-ACC-026 | FR-1.16 | Verify an authenticated user can add, list, update, and delete saved shipping addresses, including setting the default address. | Functional | Medium |
| TC-ACC-027 | FR-1.16 | Verify updating or deleting an address that belongs to another user, or that does not exist, returns the same 403 FORBIDDEN response in both cases. | Security | High |
| TC-ACC-028 | FR-1.17 | Verify a reset request for a registered email dispatches a reset email with a time-limited, single-use token, and that a request for an unregistered email returns the identical 202 response. | Functional / Security | High |
| TC-ACC-029 | FR-1.18 | Verify a valid reset token sets a new password that must satisfy the FR-1.4 policy, that the old password stops working, and that all of the user's refresh tokens are revoked. | Functional | High |
| TC-ACC-030 | FR-1.18 | Verify an expired or already-used reset token returns 410 ONE_TIME_TOKEN_EXPIRED and an unknown token returns 400 ONE_TIME_TOKEN_INVALID. | Security / Negative | High |
| TC-ACC-031 | FR-1.19 | Verify every order placed by a registered user is recorded against that user and retained, and that guest orders are not associated with any user. | Functional | Medium |
| TC-ACC-032 | FR-1.20 | Verify GET /orders returns only the caller's orders, newest first, paginated, and filterable by status. | Functional | Medium |
| TC-ACC-033 | FR-1.21 | Verify a registered user can view the full detail of any of their past orders (items, immutable unit prices, address snapshot, payment summary, status history). | Functional | Medium |
| TC-ACC-034 | FR-1.22 | Verify logout revokes the refresh token so a later refresh returns 401 TOKEN_INVALID, and that a refresh token belonging to another user is rejected with 401 TOKEN_INVALID. | Security | High |

## 13.2 Product Search and Filtering (traces to SRS §3.2.2)

Verifies text search, fuzzy matching, category navigation, multi-criteria filtering, sorting, product detail retrieval, pagination, featured products, and indexing.

| **TC ID** | **Traces to** | **Objective** | **Test Type** | **Priority** |
|----|----|----|----|----|
| TC-SRCH-001 | FR-2.1 | Verify text search matches product names and descriptions, for both guests (no token) and registered users. | Functional | High |
| TC-SRCH-002 | FR-2.2 | Verify fuzzy matching returns the intended products for queries with minor misspellings. | Functional | Medium |
| TC-SRCH-003 | FR-2.2 | Verify fuzzy matching returns relevant products for partial terms. | Functional | Medium |
| TC-SRCH-004 | FR-2.3 | Verify GET /categories returns the root categories, parentId returns direct children, GET /categories/{id} returns subcategories, and an unknown id returns 404. | Functional | Medium |
| TC-SRCH-005 | FR-2.3 | Verify filtering by a parent category also returns products in its descendant categories. | Functional | Medium |
| TC-SRCH-006 | FR-2.4 | Verify category, price range, and brand filters can be applied together and are combined with logical AND. | Functional | High |
| TC-SRCH-007 | FR-2.4 | Verify priceMin greater than priceMax, or a malformed category id, returns 400 VALIDATION_ERROR. | Functional / Negative | Low |
| TC-SRCH-008 | FR-2.5 | Verify the product detail view returns name, description, price, brand, its images (zero or more) in sort order, and availability; an unknown or malformed id returns 404. | Functional | High |
| TC-SRCH-009 | FR-2.6 | Verify search and browse results are paginated with the page, pageSize, totalItems, and totalPages envelope. | Functional | Medium |
| TC-SRCH-010 | FR-2.7 | Verify subsequent pages can be requested, contain no overlapping or missing items, and that a page beyond totalPages returns 200 with an empty list. | Functional | Medium |
| TC-SRCH-011 | FR-2.8 | Verify pageSize from 1 to 100 is honored and that 0 or 101 returns 400 VALIDATION_ERROR. | Functional / Boundary | Medium |
| TC-SRCH-012 | FR-2.9 | Verify featured products are returned independently of any search or filter, with limit honored from 1 to 50 and rejected outside that range. | Functional | Low |
| TC-SRCH-013 | FR-2.10 | Verify sort = price_asc, price_desc, name_asc, and name_desc order results correctly, including across page boundaries. | Functional | Medium |
| TC-SRCH-014 | FR-2.10 | Verify relevance is the default sort when query is present, name_asc is the default without query, and relevance without query or an unknown sort value returns 400. | Functional / Negative | Low |
| TC-SRCH-015 | FR-2.11 | Verify a newly added or updated product (name, description, price, brand) appears in search, filter, and sort results without any manual re-indexing step. | Functional | Medium |
| TC-SRCH-016 | FR-2.11 | Verify the indexes required by Product Search ICD §4.2.1 exist and that search, filter, and sort queries use them rather than full-table scans. | Database / Performance | Medium |

## 13.3 Shopping Cart (traces to SRS §3.2.3)

Verifies add, remove, and adjust operations, real-time pricing, authenticated and guest persistence, the guest-cart merge, guest checkout, pre-checkout validation, and cart-to-order conversion.

| **TC ID** | **Traces to** | **Objective** | **Test Type** | **Priority** |
|----|----|----|----|----|
| TC-CART-001 | FR-3.1 | Verify a product can be added in a specified quantity and that its current price is captured as the line's unit_price_snapshot (201). | Functional | High |
| TC-CART-002 | FR-3.1 | Verify adding a product already in the cart increments its quantity instead of creating a second line. | Functional | High |
| TC-CART-003 | FR-3.1 | Verify a quantity below 1 returns 400, an unknown product returns 404 PRODUCT_NOT_FOUND, and a quantity above inventory returns 409 INSUFFICIENT_INVENTORY. | Functional / Negative | High |
| TC-CART-004 | FR-3.2 | Verify a product can be removed entirely from the cart regardless of its quantity (200, updated cart). | Functional | High |
| TC-CART-005 | FR-3.2, FR-3.3 | Verify PATCH or DELETE of an item that is not in the caller's cart (another cart's item, or a nonexistent id) returns the same 403 FORBIDDEN response. | Security | High |
| TC-CART-006 | FR-3.3 | Verify quantity can be increased and decreased, that a quantity equal to inventory is accepted, that inventory + 1 returns 409, and that 0 returns 400. | Functional / Boundary | High |
| TC-CART-007 | FR-3.4 | Verify line totals and the cart subtotal are recalculated on every add, adjust, and remove, and that a later catalog price change does not alter an existing line's snapshot price. | Functional | High |
| TC-CART-008 | FR-3.5 | Verify an authenticated user's cart persists across sessions and devices (a second client logged in as the same user sees the same cart). | Functional | High |
| TC-CART-009 | FR-3.12 | Guest-cart merge (Cart ICD §4.1): guest cart A×3, B×1, C×2; user cart A×2; inventory A = 4, B = 0, C = 10. After login with both tokens: A = 4, B absent, C = 2; merge.adjustedProductIds = \[A, B\]; guest cart MERGED; a repeated request returns no merge object. | Functional | High |
| TC-CART-010 | FR-3.12 | Verify that if the Product Search Service is unreachable during a guest-cart merge, the request returns 502 DEPENDENCY_UNAVAILABLE, both carts are unchanged, and the merge succeeds on retry. | Functional / Reliability | Medium |
| TC-CART-011 | FR-3.6 | Verify a first guest request without a session token receives a new token in the X-Cart-Session-Token response header (readable by the web client), that resending it returns the same cart, and that the token never appears in a URL or body. | Functional | High |
| TC-CART-012 | FR-3.6 | Verify a guest cart unused for GUEST_CART_TTL_SECONDS is marked EXPIRED and that an unrecognized token results in a new, empty guest cart. | Functional | Medium |
| TC-CART-013 | FR-3.7 | Verify a guest can complete a purchase end to end without an account, that the order has a null user_id, and that the confirmation is sent to the supplied contact email. | Functional | High |
| TC-CART-014 | FR-3.8 | Verify a guest's confirmation response includes accountCreationOffer, that a registered user's is null, and that accepting the offer through AUTH-EXT-01 creates the account. | Functional | Low |
| TC-CART-015 | FR-3.9 | Verify that if inventory drops below a cart quantity before confirmation, the pre-checkout re-check returns 409 INSUFFICIENT_INVENTORY listing the products and no payment is authorized. | Functional / Negative | High |
| TC-CART-016 | FR-3.10 | Verify a successful checkout converts the cart into an order whose items, quantities, and unit prices match the cart lines and their snapshots, and that the cart status becomes CONVERTED. | Functional | High |
| TC-CART-017 | FR-3.11 | Verify the converted cart's line items are deleted and the next GET /cart returns a new, empty active cart, while a failed checkout leaves the cart ACTIVE and unchanged. | Functional | High |

## 13.4 Orders and Checkout (traces to SRS §3.2.4)

Verifies the multi-step checkout flow, address and payment handling, authorization and void, order summary accuracy, order creation, idempotency, inventory decrement, and status tracking and notification.

| **TC ID** | **Traces to** | **Objective** | **Test Type** | **Priority** |
|----|----|----|----|----|
| TC-CHK-001 | FR-4.1 | Verify the checkout proceeds through address, payment selection, review, and confirmation steps and completes successfully when followed in order. | Functional | High |
| TC-CHK-002 | FR-4.1 | Verify an out-of-order step returns 409 CHECKOUT_STEP_OUT_OF_ORDER naming the required step, that re-submitting an earlier step clears later ones, and that a cart change after review returns 409 SUMMARY_STALE. | Functional / Negative | High |
| TC-CHK-003 | FR-4.1 | Verify a checkout session older than CHECKOUT_SESSION_TTL_SECONDS returns 410 CHECKOUT_SESSION_EXPIRED and its stored payment token is discarded. | Functional / Boundary | Medium |
| TC-CHK-004 | FR-4.2 | Verify a new shipping address (and, for a guest, a contact email) is collected and echoed in the checkout session, and that an empty cart returns 409 CART_EMPTY. | Functional | High |
| TC-CHK-005 | FR-4.3 | Verify each missing required field and each malformed field (postal code, ISO 3166-1 country code, field lengths) returns 400 VALIDATION_ERROR, and that no external address-validation call is made. | Functional / Negative | High |
| TC-CHK-006 | FR-4.4 | Verify a registered user can select a saved address by savedAddressId, a guest supplying savedAddressId gets 400 VALIDATION_ERROR, and another user's or a nonexistent address gets 403 FORBIDDEN. | Functional | Medium |
| TC-CHK-007 | FR-4.5 | Verify GET /checkout/payment-methods returns the methods enabled by PAYMENT_METHODS_ENABLED and that one can be selected. | Functional | High |
| TC-CHK-008 | FR-4.5 | Verify selecting a method that is not enabled returns 400 VALIDATION_ERROR. | Functional / Negative | Low |
| TC-CHK-009 | FR-4.6 | Verify payment selection only describes the token (brand and last4) with no authorization or charge recorded by the gateway stub, that raw card fields return 400 and are not logged, and that an invalid token returns 422. | Functional / Security | High |
| TC-CHK-010 | FR-4.7 | Verify payment is authorized at confirmation before any order data is committed: the gateway stub records the authorization before any order, payment, or inventory write. | Integration | High |
| TC-CHK-011 | FR-4.7 | Verify a decline returns 402 PAYMENT_DECLINED with a declineCategory, an unreachable gateway returns 502, and a timeout returns 504, each with no database change. | Integration / Negative | High |
| TC-CHK-012 | FR-4.8 | Verify that when the order transaction fails after a successful authorization (e.g., inventory exhausted or a forced database error), it rolls back and the authorization is voided with the same checkout attempt key. | Integration / Reliability | High |
| TC-CHK-013 | FR-4.8 | Verify that an authorization approved but not acknowledged (timeout) is voided with the checkout attempt key, and that a failed void is logged without changing any order, payment, or inventory state. | Integration / Reliability | High |
| TC-CHK-014 | FR-4.9 | Verify the summary itemizes products, quantities, unit prices, line totals, subtotal, tax, shipping fee, and total, that the arithmetic follows Checkout ICD Table 6-7, and that a summaryVersion is returned. | Functional | High |
| TC-CHK-015 | FR-4.10 | Verify confirmation creates a persistent order (status PLACED) with its order items and an AUTHORIZED payment whose amount equals the order total. | Functional | High |
| TC-CHK-016 | FR-4.10 | Verify a retry with the same Idempotency-Key returns the original 201 with Idempotent-Replayed: true and creates no second order or authorization, that a failed attempt is not stored (a retry after it is processed anew), that reuse with a different body returns 409 IDEMPOTENCY_KEY_REUSED, and that a missing key returns 400. | Functional / Reliability | High |
| TC-CHK-017 | FR-4.11 | Verify every order, including orders confirmed concurrently, receives a distinct order identifier. | Functional | Medium |
| TC-CHK-018 | FR-4.12 | Verify the 201 confirmation presents the order identifier and order details and, for a registered user, a Location header for the new order. | Functional | High |
| TC-CHK-019 | FR-4.13 | Verify inventory is decremented by each ordered quantity on confirmation and is unchanged when the order is rolled back. | Functional | High |
| TC-CHK-020 | FR-4.13 | Verify that when two customers concurrently confirm orders for the last units of a product, exactly one succeeds, the other receives 409 INSUFFICIENT_INVENTORY with its authorization voided, and inventory never goes negative. | Functional / Concurrency | High |
| TC-CHK-021 | FR-4.14 | Verify valid status transitions (PLACED → PROCESSING → SHIPPED → DELIVERED, and PLACED or PROCESSING → CANCELLED) are applied (200 with orderId, status, previousStatus, and updatedAt) and recorded in status history, that invalid transitions return 409 INVALID_STATUS_TRANSITION, and that any other target status, including PLACED, returns 400 VALIDATION_ERROR. | Functional | High |
| TC-CHK-022 | FR-4.17 | Verify CANCELLED voids the authorization (payment status VOIDED) and restores each ordered product's inventory in the same transaction, and that SHIPPED and DELIVERED make no payment-gateway call. | Integration | High |
| TC-CHK-023 | FR-4.15 | Verify a registered user can view an order's current status, that another user's or a nonexistent order returns 403 FORBIDDEN, and that an unauthenticated request returns 401. | Functional | Medium |
| TC-CHK-024 | FR-4.16 | Verify ORDER_CONFIRMATION is sent after commit to the account email (registered) or contact email (guest), and that no email is sent for a rolled-back order. | Integration | High |
| TC-CHK-025 | FR-4.16 | Verify ORDER_STATUS_CHANGED is sent to the customer on every status transition. | Integration | Medium |

## 13.5 External and Inter-Service Interfaces (traces to SRS §3.1.3, §3.1.4, §2.5; ICDs)

Verifies the payment-gateway and email stubs, the JWT library, PostgreSQL, the API Gateway health reporting, and the internal service-to-service interfaces, including contract conformance and graceful degradation when a dependency is unavailable.

| **TC ID** | **Traces to** | **Objective** | **Test Type** | **Priority** |
|----|----|----|----|----|
| TC-INT-001 | SRS §3.1.3 (Payment Gateway) | Verify a successful authorization through the payment-gateway stub leaves the order and payment records in a consistent, correct state. | Integration | High |
| TC-INT-002 | SRS §3.1.3, §3.6.1 | Verify a gateway decline or timeout is handled gracefully, with no order left in a partial or inconsistent state. | Integration / Reliability | High |
| TC-INT-003 | SRS §3.1.3 (Email Delivery) | Verify verification, password-reset, and order-notification emails are dispatched through the email adapter and recorded by the email stub with the correct template and recipient. | Integration | High |
| TC-INT-004 | SRS §3.1.3, §2.5 | Verify an unavailable email service never blocks or fails the originating request and that dispatch is retried. | Integration / Reliability | Medium |
| TC-INT-005 | SRS §3.1.3 (JWT Library) | Verify each service verifies tokens locally with the shared RS256 verifier and the Auth public key, without calling Auth, and rejects bad signatures, expired tokens, a foreign signing key, a non-RS256 or wrong-issuer token, and a refresh token used as an access token, with the 401 codes of SDD §5.4. | Security | High |
| TC-INT-006 | SRS §3.1.3, §3.4 (PostgreSQL) | Verify each service connects to its schema, that /ready reflects database reachability, and that after a transient connectivity loss requests return 503 SERVICE_UNAVAILABLE with no partial writes until reconnection. | Integration / Reliability | High |
| TC-INT-007 | SRS §2.1, §3.5 | Verify the API Gateway's GET /health/services aggregates the /health and /ready status of every service and reports a stopped service as unhealthy, and that the Gateway's own /health and /ready report only the Gateway process (/ready does not depend on the database). | Integration | Medium |
| TC-INT-008 | SRS §3.1.4, §3.6.3 | Verify internal endpoints (AUTH-INT-01, CART-INT-01, PCAT-INT-01, CHK-INT-01) are not reachable through the API Gateway (404 RESOURCE_NOT_FOUND), reject a missing or wrong X-Internal-Key header with 401 UNAUTHORIZED, that AUTH-INT-01 and CART-INT-01 also require the customer's forwarded credential, and that PCAT-INT-01 and CHK-INT-01 accept the X-Internal-Key header alone. | Security | High |
| TC-INT-009 | SRS §3.6.1 | Verify that when the Auth, Cart, or Product Search Service is unreachable, dependent requests return 502 DEPENDENCY_UNAVAILABLE and change no state. | Integration / Reliability | High |
| TC-INT-010 | SRS §3.1.4 | Verify every interface in the four ICDs conforms to its documented request and response schemas, status codes, and error codes (contract tests), and that each error code maps to exactly one HTTP status. | Integration / Contract | High |

## 13.6 Logical Database Requirements (traces to SRS §3.4)

Verifies referential integrity, transactional atomicity, and data-integrity constraints defined in the FreshCart logical data model.

| **TC ID** | **Traces to** | **Objective** | **Test Type** | **Priority** |
|----|----|----|----|----|
| TC-DB-001 | SRS §3.4 | Verify foreign keys are enforced within each schema (e.g., cart_items → carts, order_items → orders, orders → order_shipping_addresses, addresses → users, product_images → products). | Database | High |
| TC-DB-002 | SRS §3.4 | Verify inventory decrement, order creation, payment recording, and cart clearing commit as one all-or-nothing transaction, by injecting a failure at each step. | Database / Reliability | High |
| TC-DB-003 | SRS §3.4 | Verify the composite uniqueness constraint on cart_items (cart_id, product_id). | Database | Medium |
| TC-DB-004 | SRS §3.4 | Verify order_items.unit_price is an immutable snapshot unaffected by later product price changes. | Database | Medium |
| TC-DB-005 | SRS §3.4 | Verify each service's tables are created in its own schema by its own versioned migrations, and that the only writes one service makes to another service's schema are the documented ones (Checkout: cart status update and cart_items delete at order placement; products.inventory_count decrement at order placement and restore at cancellation). | Database | High |
| TC-DB-006 | SRS §3.4 | Verify shipping addresses are snapshotted into order_shipping_addresses, the Auth addresses table is never written by Checkout and keeps user_id NOT NULL, and later edits or deletion of a saved address do not change a placed order. | Database | Medium |
| TC-DB-007 | SRS §3.4 | Verify no payment-gateway call is made while a database transaction is open: at order placement, authorization precedes BEGIN and any void follows ROLLBACK; at cancellation, the void precedes BEGIN. | Database / Reliability | High |

## 13.7 Performance Requirements (traces to SRS §3.3)

Verifies the quantitative response-time targets defined in SRS §3.3.

| **TC ID** | **Traces to** | **Objective** | **Test Type** | **Priority** |
|----|----|----|----|----|
| TC-PERF-001 | SRS §3.3 | Verify at least 95% of search and catalog-browsing requests complete within 500 ms under nominal load, measured at the server. | Performance | High |
| TC-PERF-002 | SRS §3.3 | Verify cart add, remove, and adjust operations reflect updated pricing to the client within 1 second under nominal load. | Performance | High |
| TC-PERF-003 | SRS §3.3 | Verify checkout submission completes server-side within 2 seconds under nominal load, excluding payment-gateway processing time. | Performance | High |
| TC-PERF-004 | SRS §3.3, §3.4 | Verify that with the gateway stub delaying one checkout by 8 seconds (just under the 10-second gateway timeout), concurrent checkouts containing the same products still meet the 2-second target (no locks held during the gateway call). | Performance / Concurrency | High |

## 13.8 Security (traces to SRS §3.6.3)

Verifies authentication/authorization controls, credential handling, transport security, payment-data handling, and resistance to common injection attacks.

| **TC ID** | **Traces to** | **Objective** | **Test Type** | **Priority** |
|----|----|----|----|----|
| TC-SEC-001 | SRS §3.6.3 | Verify JWTs are signed with RS256 only by the Auth Service, that the private key exists only in the Auth container, and that tokens carry a limited expiration renewable by refresh token. | Security | High |
| TC-SEC-002 | SRS §3.6.3 | Verify passwords are never stored or logged in plain text and only a salted bcrypt hash is persisted. | Security | High |
| TC-SEC-003 | SRS §3.6.3 | Verify all client traffic uses HTTPS with TLS 1.2 or higher and that plaintext connections are rejected. | Security | High |
| TC-SEC-004 | SRS §3.6.3 | Verify full card numbers and security codes are never received, stored, or logged, and that only brand and last four digits are retained. | Security | High |
| TC-SEC-005 | SRS §3.6.3 | Verify server-side validation and parameterized queries mitigate SQL injection and cross-site scripting in all inputs, including values echoed into emails. | Security / Penetration | High |
| TC-SEC-006 | SRS §3.6.3 | Verify a user cannot access another user's cart, profile, orders, or addresses in any authentication state, and that owner-scoped resources return the same 403 FORBIDDEN whether they belong to someone else or do not exist. | Security | High |
| TC-SEC-007 | SRS §3.6.3 | Verify unauthenticated requests to protected endpoints return 401 with no data disclosed. | Security | High |
| TC-SEC-008 | SRS §3.6.3 | Verify the guest session token is generated with cryptographically strong randomness, is never placed in a URL, and is not written to logs. | Security | Medium |
| TC-SEC-009 | SRS §3.5, §3.6.3 | Verify signing keys, the internal API key, the Gateway's TLS key, database credentials, and payment and email stub settings are supplied only through environment variables or the secret store and never committed to the repository. | Security | High |
| TC-SEC-010 | SRS §3.6.3 | Verify the API Gateway's rate limiting returns 429 RATE_LIMITED when the configured rate is exceeded on public endpoints. | Security | Medium |

## 13.9 Reliability (traces to SRS §3.6.1)

Verifies graceful error handling and transactional integrity of critical operations under failure conditions.

| **TC ID** | **Traces to** | **Objective** | **Test Type** | **Priority** |
|----|----|----|----|----|
| TC-REL-001 | SRS §3.6.1 | Verify invalid input and internal errors return the structured error envelope without stack traces, database error text, or raw gateway responses. | Reliability | Medium |
| TC-REL-002 | SRS §3.6.1 | Verify checkout and payment-processing failures roll back cleanly, leaving no partial or inconsistent state. | Reliability | High |
| TC-REL-003 | SRS §3.6.1 | Verify the payment-gateway circuit breaker opens after 5 consecutive failures within 60 seconds, fails fast with 502 while open, and half-opens after 30 seconds. | Reliability | Medium |

## 13.10 Availability (traces to SRS §3.6.2)

Assesses uptime of core catalog-browsing and checkout functions against the stated monthly availability target.

| **TC ID** | **Traces to** | **Objective** | **Test Type** | **Priority** |
|----|----|----|----|----|
| TC-AVAIL-001 | SRS §3.6.2 | Monitor core catalog-browsing and checkout functions over the test period to assess progress against the 99.5% monthly uptime target. | Availability / Monitoring | Medium |

## 13.11 Maintainability (traces to SRS §3.6.4)

Verifies automated test coverage, versioned schema migrations, and the layering and shared-library structure required by SRS §3.6.4.

| **TC ID** | **Traces to** | **Objective** | **Test Type** | **Priority** |
|----|----|----|----|----|
| TC-MAINT-001 | SRS §3.6.4 | Verify the automated test suite covers the core functional requirements and runs successfully in the CI pipeline. | Maintainability / Process | Medium |
| TC-MAINT-002 | SRS §3.6.4 | Verify each service's schema changes are applied through versioned migration scripts that can be rolled back cleanly. | Maintainability | Medium |
| TC-MAINT-003 | SRS §3.6.4 | Verify each service separates routing, business logic, and data access, and that shared concerns (database connection, health checks, error handling, startup) come from packages/shared rather than being duplicated. | Maintainability / Review | Low |

## 13.12 Portability (traces to SRS §3.6.5)

Verifies every service container runs unmodified across differing host environments, with configuration supplied only through environment variables.

| **TC ID** | **Traces to** | **Objective** | **Test Type** | **Priority** |
|----|----|----|----|----|
| TC-PORT-001 | SRS §3.6.5 | Verify every service and the database build and run correctly on at least two different host operating systems or cloud environments without source-level changes. | Portability | Low |
| TC-PORT-002 | SRS §3.5, §3.6.5 | Verify all environment-specific configuration (connection strings, keys, credentials, ports) is supplied through environment variables, so the same images run unchanged in development, integration, and staging. | Portability | Medium |

# 14. Requirements Traceability Matrix

The following matrix maps every functional and non-functional requirement identified in the FreshCart SRS, Version 1.2, to the test case(s) in Section 13 that verify it. This matrix is maintained as a living artifact and updated whenever the SRS or the test suite changes, to ensure continued full traceability between requirements and verification.

| **SRS Feature Area** | **Requirement ID** | **Test Case ID(s)** |
|----|----|----|
| User Account Management (SRS §3.2.1) | FR-1.1 | TC-ACC-001, TC-ACC-002 |
| User Account Management (SRS §3.2.1) | FR-1.2 | TC-ACC-003 |
| User Account Management (SRS §3.2.1) | FR-1.3 | TC-ACC-004 |
| User Account Management (SRS §3.2.1) | FR-1.4 | TC-ACC-005, TC-ACC-006, TC-ACC-007, TC-ACC-008, TC-ACC-009, TC-ACC-010, TC-ACC-011 |
| User Account Management (SRS §3.2.1) | FR-1.5 | TC-ACC-012 |
| User Account Management (SRS §3.2.1) | FR-1.6 | TC-ACC-013, TC-ACC-014 |
| User Account Management (SRS §3.2.1) | FR-1.7 | TC-ACC-015 |
| User Account Management (SRS §3.2.1) | FR-1.8 | TC-ACC-016 |
| User Account Management (SRS §3.2.1) | FR-1.9 | TC-ACC-017 |
| User Account Management (SRS §3.2.1) | FR-1.10 | TC-ACC-018 |
| User Account Management (SRS §3.2.1) | FR-1.11 | TC-ACC-019 |
| User Account Management (SRS §3.2.1) | FR-1.12 | TC-ACC-020 |
| User Account Management (SRS §3.2.1) | FR-1.13 | TC-ACC-021 |
| User Account Management (SRS §3.2.1) | FR-1.14 | TC-ACC-022, TC-ACC-023 |
| User Account Management (SRS §3.2.1) | FR-1.15 | TC-ACC-024, TC-ACC-025 |
| User Account Management (SRS §3.2.1) | FR-1.16 | TC-ACC-026, TC-ACC-027 |
| User Account Management (SRS §3.2.1) | FR-1.17 | TC-ACC-028 |
| User Account Management (SRS §3.2.1) | FR-1.18 | TC-ACC-029, TC-ACC-030 |
| User Account Management (SRS §3.2.1) | FR-1.19 | TC-ACC-031 |
| User Account Management (SRS §3.2.1) | FR-1.20 | TC-ACC-032 |
| User Account Management (SRS §3.2.1) | FR-1.21 | TC-ACC-033 |
| User Account Management (SRS §3.2.1) | FR-1.22 | TC-ACC-034 |
| Product Search and Filtering (SRS §3.2.2) | FR-2.1 | TC-SRCH-001 |
| Product Search and Filtering (SRS §3.2.2) | FR-2.2 | TC-SRCH-002, TC-SRCH-003 |
| Product Search and Filtering (SRS §3.2.2) | FR-2.3 | TC-SRCH-004, TC-SRCH-005 |
| Product Search and Filtering (SRS §3.2.2) | FR-2.4 | TC-SRCH-006, TC-SRCH-007 |
| Product Search and Filtering (SRS §3.2.2) | FR-2.5 | TC-SRCH-008 |
| Product Search and Filtering (SRS §3.2.2) | FR-2.6 | TC-SRCH-009 |
| Product Search and Filtering (SRS §3.2.2) | FR-2.7 | TC-SRCH-010 |
| Product Search and Filtering (SRS §3.2.2) | FR-2.8 | TC-SRCH-011 |
| Product Search and Filtering (SRS §3.2.2) | FR-2.9 | TC-SRCH-012 |
| Product Search and Filtering (SRS §3.2.2) | FR-2.10 | TC-SRCH-013, TC-SRCH-014 |
| Product Search and Filtering (SRS §3.2.2) | FR-2.11 | TC-SRCH-015, TC-SRCH-016 |
| Shopping Cart (SRS §3.2.3) | FR-3.1 | TC-CART-001, TC-CART-002, TC-CART-003 |
| Shopping Cart (SRS §3.2.3) | FR-3.2 | TC-CART-004, TC-CART-005 |
| Shopping Cart (SRS §3.2.3) | FR-3.3 | TC-CART-005, TC-CART-006 |
| Shopping Cart (SRS §3.2.3) | FR-3.4 | TC-CART-007 |
| Shopping Cart (SRS §3.2.3) | FR-3.5 | TC-CART-008 |
| Shopping Cart (SRS §3.2.3) | FR-3.6 | TC-CART-011, TC-CART-012 |
| Shopping Cart (SRS §3.2.3) | FR-3.7 | TC-CART-013 |
| Shopping Cart (SRS §3.2.3) | FR-3.8 | TC-CART-014 |
| Shopping Cart (SRS §3.2.3) | FR-3.9 | TC-CART-015 |
| Shopping Cart (SRS §3.2.3) | FR-3.10 | TC-CART-016 |
| Shopping Cart (SRS §3.2.3) | FR-3.11 | TC-CART-017 |
| Shopping Cart (SRS §3.2.3) | FR-3.12 | TC-CART-009, TC-CART-010 |
| Orders and Checkout (SRS §3.2.4) | FR-4.1 | TC-CHK-001, TC-CHK-002, TC-CHK-003 |
| Orders and Checkout (SRS §3.2.4) | FR-4.2 | TC-CHK-004 |
| Orders and Checkout (SRS §3.2.4) | FR-4.3 | TC-CHK-005 |
| Orders and Checkout (SRS §3.2.4) | FR-4.4 | TC-CHK-006 |
| Orders and Checkout (SRS §3.2.4) | FR-4.5 | TC-CHK-007, TC-CHK-008 |
| Orders and Checkout (SRS §3.2.4) | FR-4.6 | TC-CHK-009 |
| Orders and Checkout (SRS §3.2.4) | FR-4.7 | TC-CHK-010, TC-CHK-011 |
| Orders and Checkout (SRS §3.2.4) | FR-4.8 | TC-CHK-012, TC-CHK-013 |
| Orders and Checkout (SRS §3.2.4) | FR-4.9 | TC-CHK-014 |
| Orders and Checkout (SRS §3.2.4) | FR-4.10 | TC-CHK-015, TC-CHK-016 |
| Orders and Checkout (SRS §3.2.4) | FR-4.11 | TC-CHK-017 |
| Orders and Checkout (SRS §3.2.4) | FR-4.12 | TC-CHK-018 |
| Orders and Checkout (SRS §3.2.4) | FR-4.13 | TC-CHK-019, TC-CHK-020 |
| Orders and Checkout (SRS §3.2.4) | FR-4.14 | TC-CHK-021 |
| Orders and Checkout (SRS §3.2.4) | FR-4.15 | TC-CHK-023 |
| Orders and Checkout (SRS §3.2.4) | FR-4.16 | TC-CHK-024, TC-CHK-025 |
| Orders and Checkout (SRS §3.2.4) | FR-4.17 | TC-CHK-022 |
| External / Inter-Service Interfaces (SRS §3.1.3, §3.1.4, §2.5) | SRS §3.1.3 (Payment Gateway) | TC-INT-001 |
| External / Inter-Service Interfaces (SRS §3.1.3, §3.1.4, §2.5) | SRS §3.1.3, §3.6.1 | TC-INT-002 |
| External / Inter-Service Interfaces (SRS §3.1.3, §3.1.4, §2.5) | SRS §3.1.3 (Email Delivery) | TC-INT-003 |
| External / Inter-Service Interfaces (SRS §3.1.3, §3.1.4, §2.5) | SRS §3.1.3, §2.5 | TC-INT-004 |
| External / Inter-Service Interfaces (SRS §3.1.3, §3.1.4, §2.5) | SRS §3.1.3 (JWT Library) | TC-INT-005 |
| External / Inter-Service Interfaces (SRS §3.1.3, §3.1.4, §2.5) | SRS §3.1.3, §3.4 (PostgreSQL) | TC-INT-006 |
| External / Inter-Service Interfaces (SRS §3.1.3, §3.1.4, §2.5) | SRS §2.1, §3.5 | TC-INT-007 |
| External / Inter-Service Interfaces (SRS §3.1.3, §3.1.4, §2.5) | SRS §3.1.4, §3.6.3 | TC-INT-008 |
| External / Inter-Service Interfaces (SRS §3.1.3, §3.1.4, §2.5) | SRS §3.6.1 | TC-INT-009 |
| External / Inter-Service Interfaces (SRS §3.1.3, §3.1.4, §2.5) | SRS §3.1.4 | TC-INT-010 |
| Logical Database Requirements (SRS §3.4) | SRS §3.4 | TC-DB-001, TC-DB-002, TC-DB-003, TC-DB-004, TC-DB-005, TC-DB-006, TC-DB-007 |
| Performance Requirements (SRS §3.3) | SRS §3.3 | TC-PERF-001, TC-PERF-002, TC-PERF-003 |
| Performance Requirements (SRS §3.3) | SRS §3.3, §3.4 | TC-PERF-004 |
| Security (SRS §3.6.3) | SRS §3.6.3 | TC-SEC-001, TC-SEC-002, TC-SEC-003, TC-SEC-004, TC-SEC-005, TC-SEC-006, TC-SEC-007, TC-SEC-008, TC-SEC-010 |
| Security (SRS §3.6.3) | SRS §3.5, §3.6.3 | TC-SEC-009 |
| Reliability (SRS §3.6.1) | SRS §3.6.1 | TC-REL-001, TC-REL-002, TC-REL-003 |
| Availability (SRS §3.6.2) | SRS §3.6.2 | TC-AVAIL-001 |
| Maintainability (SRS §3.6.4) | SRS §3.6.4 | TC-MAINT-001, TC-MAINT-002, TC-MAINT-003 |
| Portability (SRS §3.6.5) | SRS §3.6.5 | TC-PORT-001 |
| Portability (SRS §3.6.5) | SRS §3.5, §3.6.5 | TC-PORT-002 |
| Environment Characteristics (SRS §3.5) | SRS §3.5 | TC-INT-007, TC-SEC-009, TC-PORT-002 |

# 15. Approval

This Software Test Plan requires review and approval by the following stakeholders prior to the start of the test phases described in Section 10.

| **Role**                             | **Name** | **Signature** | **Date** |
|--------------------------------------|----------|---------------|----------|
| Project Manager                      |          |               |          |
| QA / Test Lead                       |          |               |          |
| Engineering Lead                     |          |               |          |
| Product Owner / Business Stakeholder |          |               |          |
