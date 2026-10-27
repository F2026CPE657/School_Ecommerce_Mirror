-- Generated via in-browser Gemini
-- Modified by Nathan
-- .devcontainer/initdb.sql
-- Dev database schema and seed data: the logical data model of SRS v1.2 §3.4
-- (docs/srs.md), with FR references per table. v1.2 §3.4 gap: every service
-- but Auth still uses the public schema rather than a schema of its own.

-- Fuzzy (trigram) text search for GET /products (ICD PCAT-EXT-01).
-- FR-2.2: fuzzy matching. FR-2.11: searchable product index.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
-- How close a search term must be to a word in a product's name or
-- description for `<%` to match. The default (0.6) misses common typos such as
-- "mozarela" (0.55 against "Mozzarella"); unrelated products score ~0.2. Set on
-- the database (whichever one this script initializes) so every connection
-- gets it and the query can keep using the indexable `<%` operator.
DO $$ BEGIN
    EXECUTE format('ALTER DATABASE %I SET pg_trgm.word_similarity_threshold = 0.5', current_database());
END $$;

-- Legacy placeholder (read by the gateway's dev route); not an SRS v1.2 §3.4
-- entity. The Users entity is auth.users below.
CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    username TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Hierarchical: a NULL parent means a top-level category.
-- SRS §3.4 Categories. FR-2.3: hierarchical category browsing.
CREATE TABLE IF NOT EXISTS categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    parent_category_id UUID REFERENCES categories (id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS categories_parent_idx ON categories (parent_category_id);

-- SRS §3.4 Products. FR-2.5: name, description, price, brand, availability
-- (from inventory_count). inventory_count also backs FR-3.3, FR-3.9, FR-4.13.
CREATE TABLE IF NOT EXISTS products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sku TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    price DECIMAL(10, 2) NOT NULL CHECK (price >= 0),
    brand TEXT NOT NULL,
    category_id UUID NOT NULL REFERENCES categories (id),
    inventory_count INTEGER NOT NULL DEFAULT 0 CHECK (inventory_count >= 0),
    -- FR-2.9: curated featured products (no route reads it yet).
    is_featured BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
-- FR-2.4, FR-2.11: indexes for the category, brand, and price filters, and
-- trigram indexes for text and fuzzy search (FR-2.1, FR-2.2).
CREATE INDEX IF NOT EXISTS products_category_idx ON products (category_id);
CREATE INDEX IF NOT EXISTS products_brand_idx ON products (lower(brand));
CREATE INDEX IF NOT EXISTS products_price_idx ON products (price);
CREATE INDEX IF NOT EXISTS products_name_trgm_idx ON products USING GIN (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS products_description_trgm_idx ON products USING GIN (description gin_trgm_ops);

-- SRS §3.4 Product_Images. FR-2.5: one or more images per product.
CREATE TABLE IF NOT EXISTS product_images (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS product_images_product_idx ON product_images (product_id, sort_order);

-- Cart Service (ICD CART-EXT-01..04, CART-INT-01..02). A cart belongs to
-- either a registered user (the access token's `sub`) or a guest (identified by
-- the SHA-256 of their X-Cart-Session-Token; the token itself is never stored).
-- SRS §3.4 Carts. FR-3.5: a user's persistent cart. FR-3.6: a guest's
-- session cart. status CONVERTED: FR-3.10, FR-3.11.
CREATE TABLE IF NOT EXISTS carts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT,
    session_token_hash TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CONVERTED', 'EXPIRED')),
    -- Guest carts only: pushed forward on every use, EXPIRED once passed.
    expires_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CHECK ((user_id IS NULL) <> (session_token_hash IS NULL))
);
-- At most one ACTIVE cart per registered user; a CONVERTED one is history
-- (FR-3.5).
CREATE UNIQUE INDEX IF NOT EXISTS carts_active_user_idx ON carts (user_id) WHERE status = 'ACTIVE';

-- No foreign key to products: the catalog belongs to the Product Search
-- Service, which the Cart Service only reaches through PCAT-INT-01.
-- SRS §3.4 Cart_Items, unique on (cart_id, product_id). FR-3.1–FR-3.4: the
-- cart's line items, quantities, and price snapshots.
CREATE TABLE IF NOT EXISTS cart_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cart_id UUID NOT NULL REFERENCES carts (id) ON DELETE CASCADE,
    product_id UUID NOT NULL,
    -- Snapshotted from the catalog when the product is first added.
    name TEXT NOT NULL,
    unit_price_snapshot DECIMAL(10, 2) NOT NULL CHECK (unit_price_snapshot >= 0),
    quantity INTEGER NOT NULL CHECK (quantity >= 1),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (cart_id, product_id)
);

-- Checkout/Order Service (Checkout/Order Service ICD v1.2 §5.2). The cart
-- and products tables above are written by Checkout only inside the
-- order-placement transaction (§4.3): CART-INT-02 clears the cart (§5.3) and
-- inventory is decremented (§5.5).
-- ICD v1.2 gaps: v1.2 puts these tables in a "checkout" schema (via
-- CHECKOUT_DB_URL) and stores address snapshots in an order_shipping_addresses
-- table. Some column names differ too; see services/checkout/src/order-store.ts.

-- Checkout ICD §4.2, Table 6-1 (FR-4.1, FR-4.2, FR-4.6): one checkout session per cart. Re-submitting an
-- earlier step clears the columns of the later ones.
CREATE TABLE IF NOT EXISTS checkout_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cart_id UUID NOT NULL UNIQUE REFERENCES carts (id) ON DELETE CASCADE,
    -- The access token's `sub`; NULL for a guest checkout.
    user_id TEXT,
    step TEXT NOT NULL CHECK (step IN ('ADDRESS_COMPLETE', 'PAYMENT_COMPLETE', 'REVIEWED', 'CONFIRMED', 'EXPIRED')),
    shipping_address JSONB NOT NULL,
    address_validation TEXT NOT NULL CHECK (address_validation IN ('VERIFIED', 'NORMALIZED', 'UNVERIFIED')),
    contact_email TEXT,
    -- Display attributes only (method, brand, last4, expiry); never card data.
    -- ICD v1.2 gap: Table 6-1 excludes the expiry date.
    payment_method JSONB,
    -- The gateway's opaque single-use token (Checkout ICD §9.2); cleared on confirmation.
    payment_token TEXT,
    summary_version TEXT,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Checkout ICD Table 6-3 (FR-4.10, FR-4.11): one row per placed order. Totals and the
-- shipping address are snapshots taken at confirmation and never change.
CREATE TABLE IF NOT EXISTS orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- The access token's `sub`; NULL for a guest order (FR-3.7), which never
    -- appears in order history (FR-1.19, FR-1.20, Checkout ICD §9.3).
    user_id TEXT,
    -- One order per cart (FR-3.10, Checkout ICD §9.6).
    cart_id UUID NOT NULL UNIQUE,
    contact_email TEXT,
    -- FR-4.14: current order status.
    status TEXT NOT NULL DEFAULT 'PLACED' CHECK (status IN ('PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED')),
    subtotal DECIMAL(10, 2) NOT NULL CHECK (subtotal >= 0),
    tax DECIMAL(10, 2) NOT NULL CHECK (tax >= 0),
    shipping_fee DECIMAL(10, 2) NOT NULL CHECK (shipping_fee >= 0),
    total DECIMAL(10, 2) NOT NULL CHECK (total >= 0),
    currency CHAR(3) NOT NULL,
    ship_line1 TEXT NOT NULL,
    ship_line2 TEXT,
    ship_city TEXT NOT NULL,
    ship_region TEXT NOT NULL,
    ship_postal_code TEXT NOT NULL,
    ship_country CHAR(2) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    status_updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- FR-1.20: a user's past orders, newest first.
CREATE INDEX IF NOT EXISTS orders_user_created_idx ON orders (user_id, created_at DESC);

-- Checkout ICD Table 6-4: product_id is a logical reference, with no foreign key (SDD §3.3).
-- The line keeps the name and price it was ordered at (SRS §3.4, TC-DB-004).
CREATE TABLE IF NOT EXISTS order_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    product_id UUID NOT NULL,
    name TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity >= 1),
    unit_price DECIMAL(10, 2) NOT NULL CHECK (unit_price >= 0),
    line_total DECIMAL(10, 2) NOT NULL CHECK (line_total >= 0),
    UNIQUE (order_id, position)
);

-- Checkout ICD §5.2 (FR-4.14): append-only audit of every status an order has been in.
CREATE TABLE IF NOT EXISTS order_status_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED')),
    changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_status_history_order_idx ON order_status_history (order_id, changed_at);

-- Checkout ICD Table 6-5: the payment authorized for an order. Display fields only; no card
-- number, CVV, or payment token is ever stored (Checkout ICD §9.2).
-- SRS §3.4 Payments. FR-4.7, FR-4.8: authorization and void. (SRS §3.6.3
-- allows only brand and last four digits; expiry_month/year exceed that.)
-- ICD v1.2 gap: v1.2 allows only AUTHORIZED and VOIDED (no capture).
CREATE TABLE IF NOT EXISTS payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL UNIQUE REFERENCES orders (id) ON DELETE CASCADE,
    gateway_reference TEXT NOT NULL,
    method TEXT NOT NULL,
    brand TEXT,
    last4 CHAR(4),
    expiry_month INTEGER,
    expiry_year INTEGER,
    status TEXT NOT NULL CHECK (status IN ('AUTHORIZED', 'CAPTURED', 'VOIDED')),
    amount DECIMAL(10, 2) NOT NULL CHECK (amount >= 0),
    currency CHAR(3) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Checkout ICD §9.6: CHK-EXT-05's Idempotency-Key, kept 24 hours. The identity and request
-- body are stored as SHA-256 hashes; `response` is the original 201 body.
CREATE TABLE IF NOT EXISTS idempotency_keys (
    key UUID PRIMARY KEY,
    identity_hash TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    order_id UUID NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    response JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Optional initial seed data
INSERT INTO users (email, username) VALUES
    ('dev@example.com', 'Dev User');

-- ---------------------------------------------------------------------------
-- Auth Service schema (Auth Service ICD v1.2 §4.2, docs/icd/auth-service.md).
-- Owned and accessed exclusively by services/auth; no other service may
-- query these tables directly.
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS auth;

-- SRS §3.4 Users. FR-1.1: registration fields. FR-1.3: unique email. FR-1.6:
-- email_verified. FR-1.15: profile (display_name, contact_phone). SRS §3.6.3:
-- a password hash, never the password.
CREATE TABLE IF NOT EXISTS auth.users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Stored lower-cased, so uniqueness is case-insensitive.
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    contact_phone TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- SRS §3.4 Addresses. FR-1.16: saved shipping addresses. FR-4.4: selectable
-- at checkout.
CREATE TABLE IF NOT EXISTS auth.addresses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    line1 TEXT NOT NULL,
    line2 TEXT,
    city TEXT NOT NULL,
    region TEXT NOT NULL,
    postal_code TEXT NOT NULL,
    country TEXT NOT NULL,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS addresses_user_id_idx ON auth.addresses (user_id);

-- `token` holds the SHA-256 of the token that was emailed, never the token
-- itself, so a database leak doesn't hand out usable links.
-- FR-1.5, FR-1.6: time-limited email-verification tokens.
CREATE TABLE IF NOT EXISTS auth.email_verification_tokens (
    token TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ
);

-- FR-1.17, FR-1.18: time-limited, single-use password-reset tokens.
CREATE TABLE IF NOT EXISTS auth.password_reset_tokens (
    token TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ
);

-- FR-1.9, FR-1.11: refresh tokens and their lifetime. FR-1.22: revoked on
-- logout.
CREATE TABLE IF NOT EXISTS auth.refresh_tokens (
    jti UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    issued_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS refresh_tokens_user_id_idx ON auth.refresh_tokens (user_id);

-- One row per key: "account:<normalized email>" and "ip:<source ip>", so
-- login failures are tracked per account AND per source IP.
-- FR-1.14: lock after three consecutive failures, for a cool-down period.
CREATE TABLE IF NOT EXISTS auth.auth_failure_counters (
    account_key TEXT PRIMARY KEY,
    source_ip TEXT,
    failure_count INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ
);


-- Fixed IDs so tests and docs can refer to them.
INSERT INTO categories (id, name, parent_category_id) VALUES
    ('00000000-0000-4000-a000-000000000001', 'Produce', NULL),
    ('00000000-0000-4000-a000-000000000002', 'Fruits', '00000000-0000-4000-a000-000000000001'),
    ('00000000-0000-4000-a000-000000000003', 'Vegetables', '00000000-0000-4000-a000-000000000001'),
    ('00000000-0000-4000-a000-000000000004', 'Dairy', NULL),
    ('00000000-0000-4000-a000-000000000005', 'Milk', '00000000-0000-4000-a000-000000000004'),
    ('00000000-0000-4000-a000-000000000006', 'Cheese', '00000000-0000-4000-a000-000000000004'),
    ('00000000-0000-4000-a000-000000000007', 'Bakery', NULL);

INSERT INTO products (id, sku, name, description, price, brand, category_id, inventory_count, is_featured) VALUES
    ('00000000-0000-4000-b000-000000000001', 'PRD-0001', 'Organic Bananas', 'A bunch of ripe organic bananas, about 2 lbs.', 0.69, 'FreshFarms', '00000000-0000-4000-a000-000000000002', 150, TRUE),
    ('00000000-0000-4000-b000-000000000002', 'PRD-0002', 'Honeycrisp Apples', 'Crisp, sweet apples sold by the pound.', 2.49, 'FreshFarms', '00000000-0000-4000-a000-000000000002', 80, FALSE),
    ('00000000-0000-4000-b000-000000000003', 'PRD-0003', 'Strawberries', 'One pound clamshell of fresh strawberries.', 3.99, 'BerryGood', '00000000-0000-4000-a000-000000000002', 0, TRUE),
    ('00000000-0000-4000-b000-000000000004', 'PRD-0004', 'Baby Carrots', 'Peeled and washed baby carrots, 1 lb bag.', 1.29, 'GreenValley', '00000000-0000-4000-a000-000000000003', 60, FALSE),
    ('00000000-0000-4000-b000-000000000005', 'PRD-0005', 'Broccoli Crowns', 'Fresh broccoli crowns sold by the pound.', 1.99, 'GreenValley', '00000000-0000-4000-a000-000000000003', 45, FALSE),
    ('00000000-0000-4000-b000-000000000006', 'PRD-0006', 'Whole Milk', 'One gallon of vitamin D whole milk.', 3.49, 'DairyPure', '00000000-0000-4000-a000-000000000005', 30, TRUE),
    ('00000000-0000-4000-b000-000000000007', 'PRD-0007', 'Oat Milk', 'Half gallon of original oat milk, dairy free.', 4.29, 'Oatly', '00000000-0000-4000-a000-000000000005', 25, FALSE),
    ('00000000-0000-4000-b000-000000000008', 'PRD-0008', 'Sharp Cheddar Cheese', 'Aged sharp cheddar, 8 oz block.', 4.99, 'Tillamook', '00000000-0000-4000-a000-000000000006', 40, FALSE),
    ('00000000-0000-4000-b000-000000000009', 'PRD-0009', 'Fresh Mozzarella', 'Soft fresh mozzarella ball, 8 oz.', 5.49, 'BelGioioso', '00000000-0000-4000-a000-000000000006', 0, FALSE),
    ('00000000-0000-4000-b000-000000000010', 'PRD-0010', 'Sourdough Bread', 'Crusty artisan sourdough loaf, baked daily.', 5.99, 'CityBakery', '00000000-0000-4000-a000-000000000007', 20, TRUE),
    ('00000000-0000-4000-b000-000000000011', 'PRD-0011', 'Banana Nut Muffins', 'Four pack of banana nut muffins.', 6.49, 'CityBakery', '00000000-0000-4000-a000-000000000007', 12, FALSE);

INSERT INTO product_images (product_id, url, sort_order) VALUES
    ('00000000-0000-4000-b000-000000000001', '/images/products/prd-0001-1.jpg', 0),
    ('00000000-0000-4000-b000-000000000001', '/images/products/prd-0001-2.jpg', 1),
    ('00000000-0000-4000-b000-000000000002', '/images/products/prd-0002-1.jpg', 0),
    ('00000000-0000-4000-b000-000000000006', '/images/products/prd-0006-1.jpg', 0),
    ('00000000-0000-4000-b000-000000000010', '/images/products/prd-0010-1.jpg', 0);
