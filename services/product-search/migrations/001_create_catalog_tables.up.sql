-- Product Search Service schema "search" (Product Search ICD v1.2 §4.2,
-- §4.2.1, Tables 5-1..5-4; SRS v1.2 §3.4; SDD v1.2 §3.2). Applied by the
-- service's migration runner (packages/shared/src/migrations.ts) with
-- search_path = search. Needs the pg_trgm extension, which the database
-- initialization script (.devcontainer/initdb.sql) creates in public.
-- The Checkout/Order Service writes products.inventory_count directly
-- (search.products, PS ICD §4.5); nothing else outside this service touches
-- these tables.

-- Hierarchical: a NULL parent means a top-level category.
-- SRS §3.4 Categories. FR-2.3: hierarchical category browsing.
CREATE TABLE categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    parent_category_id UUID REFERENCES categories (id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX categories_parent_idx ON categories (parent_category_id);

-- SRS §3.4 Products. FR-2.5: name, description, price, brand, availability
-- (from inventory_count). inventory_count also backs FR-3.3, FR-3.9, FR-4.13.
CREATE TABLE products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- §4.2.1: unique index on sku.
    sku TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    price NUMERIC(12, 2) NOT NULL CHECK (price >= 0),
    brand TEXT NOT NULL,
    category_id UUID NOT NULL REFERENCES categories (id),
    inventory_count INTEGER NOT NULL DEFAULT 0 CHECK (inventory_count >= 0),
    -- FR-2.9: curated featured products.
    is_featured BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- §4.2.1 Required Indexing Strategy (FR-2.2, FR-2.4, FR-2.10, FR-2.11):
-- trigram indexes for text and fuzzy search (FR-2.1, FR-2.2);
CREATE INDEX products_name_trgm_idx ON products USING GIN (name public.gin_trgm_ops);
CREATE INDEX products_description_trgm_idx ON products USING GIN (description public.gin_trgm_ops);
-- the multi-criteria filters (category, price range, brand; FR-2.4);
CREATE INDEX products_category_price_brand_idx ON products (category_id, price, brand);
-- price sorts without a category filter (FR-2.10);
CREATE INDEX products_price_idx ON products (price);
-- the case-insensitive brand filter (FR-2.4);
CREATE INDEX products_brand_idx ON products (lower(brand));
-- the default name ordering and name_asc / name_desc (FR-2.10).
CREATE INDEX products_name_idx ON products (name);

-- SRS §3.4 Product_Images, PS ICD Table 5-4. FR-2.5: zero or more images per
-- product; the lowest sort_order (ties by id) is the primary image.
CREATE TABLE product_images (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX product_images_product_idx ON product_images (product_id, sort_order);
