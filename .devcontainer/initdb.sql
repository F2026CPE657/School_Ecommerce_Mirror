-- Generated via in-browser Gemini
-- Modified by Nathan
-- .devcontainer/initdb.sql

-- Fuzzy (trigram) text search for GET /products (ICD PCAT-EXT-01).
CREATE EXTENSION IF NOT EXISTS pg_trgm;
-- How close a search term must be to a word in a product's name or
-- description for `<%` to match. The default (0.6) misses common typos such as
-- "mozarela" (0.55 against "Mozzarella"); unrelated products score ~0.2. Set on
-- the database (whichever one this script initializes) so every connection
-- gets it and the query can keep using the indexable `<%` operator.
DO $$ BEGIN
    EXECUTE format('ALTER DATABASE %I SET pg_trgm.word_similarity_threshold = 0.5', current_database());
END $$;

CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    username TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Hierarchical: a NULL parent means a top-level category.
CREATE TABLE IF NOT EXISTS categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    parent_category_id UUID REFERENCES categories (id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS categories_parent_idx ON categories (parent_category_id);

CREATE TABLE IF NOT EXISTS products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sku TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    price DECIMAL(10, 2) NOT NULL CHECK (price >= 0),
    brand TEXT NOT NULL,
    category_id UUID NOT NULL REFERENCES categories (id),
    inventory_count INTEGER NOT NULL DEFAULT 0 CHECK (inventory_count >= 0),
    is_featured BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS products_category_idx ON products (category_id);
CREATE INDEX IF NOT EXISTS products_brand_idx ON products (lower(brand));
CREATE INDEX IF NOT EXISTS products_price_idx ON products (price);
CREATE INDEX IF NOT EXISTS products_name_trgm_idx ON products USING GIN (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS products_description_trgm_idx ON products USING GIN (description gin_trgm_ops);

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
-- At most one ACTIVE cart per registered user; a CONVERTED one is history.
CREATE UNIQUE INDEX IF NOT EXISTS carts_active_user_idx ON carts (user_id) WHERE status = 'ACTIVE';

-- No foreign key to products: the catalog belongs to the Product Search
-- Service, which the Cart Service only reaches through PCAT-INT-01.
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

-- Optional initial seed data
INSERT INTO users (email, username) VALUES
    ('dev@example.com', 'Dev User');

-- ---------------------------------------------------------------------------
-- Auth Service schema (docs/auth-service-implementation-notes.md §1).
-- Owned and accessed exclusively by services/auth; no other service may
-- query these tables directly.
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS auth;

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
CREATE TABLE IF NOT EXISTS auth.email_verification_tokens (
    token TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS auth.password_reset_tokens (
    token TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ
);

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
