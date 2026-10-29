-- Checkout/Order Service schema "checkout" (Checkout/Order Service ICD v1.2
-- §5.2, Tables 6-3..6-6; SRS v1.2 §3.4; SDD v1.2 §3.2, §3.3). Applied by the
-- service's migration runner (packages/shared/src/migrations.ts) with
-- search_path = checkout; applied versions are tracked in
-- checkout.schema_migrations.
-- References within this schema are enforced foreign keys. References to
-- other services' entities (users, products, carts) are logical references
-- with no foreign key (SDD §3.3). The order transaction's writes to other
-- schemas are schema-qualified in the code (cart.carts, cart.cart_items,
-- search.products).
-- Money is NUMERIC(12, 2) throughout (Tables 6-3..6-5).

-- ICD §4.2, §5.2, Table 6-1 (FR-4.1, FR-4.2, FR-4.6): one checkout attempt
-- against one cart. Re-submitting an earlier step clears the columns of the
-- later ones. user_id (registered) or session_token_hash (SHA-256 of a
-- guest's X-Cart-Session-Token) records who opened the session at CHK-EXT-01.
-- card_brand and card_last4 are the only card data held: no card number,
-- CVV, or expiry date (SRS §3.6.3); payment_token_ref holds the gateway's
-- opaque single-use token until confirmation or expiry.
CREATE TABLE checkout_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Logical reference to cart.carts.id (no foreign key, SDD §3.3).
    cart_id UUID NOT NULL,
    -- Logical reference to auth.users.id; NULL for a guest checkout.
    user_id UUID,
    session_token_hash TEXT,
    step TEXT NOT NULL CHECK (step IN ('ADDRESS_COMPLETE', 'PAYMENT_COMPLETE', 'REVIEWED', 'CONFIRMED', 'EXPIRED')),
    shipping_address JSONB NOT NULL,
    contact_email TEXT,
    payment_method TEXT,
    payment_token_ref TEXT,
    card_brand TEXT,
    card_last4 CHAR(4) CHECK (card_last4 ~ '^[0-9]{4}$'),
    summary_version TEXT,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((user_id IS NULL) <> (session_token_hash IS NULL))
);
-- ICD §5.2: at most one non-terminal session per cart.
CREATE UNIQUE INDEX checkout_sessions_open_cart_idx ON checkout_sessions (cart_id)
    WHERE step NOT IN ('CONFIRMED', 'EXPIRED');
-- Finding the caller's open session by identity (ICD §4.1, §5.2).
CREATE INDEX checkout_sessions_user_idx ON checkout_sessions (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX checkout_sessions_session_token_idx ON checkout_sessions (session_token_hash)
    WHERE session_token_hash IS NOT NULL;

-- ICD §5.2 order_shipping_addresses (SRS §3.4 Order_Shipping_Addresses):
-- the immutable copy of the shipping address used by one order, registered
-- or guest. source_address_id is the saved address (auth.addresses.id) it was
-- copied from, if any: information only, no foreign key.
CREATE TABLE order_shipping_addresses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    line1 TEXT NOT NULL,
    line2 TEXT,
    city TEXT NOT NULL,
    region TEXT NOT NULL,
    postal_code TEXT NOT NULL,
    country CHAR(2) NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
    source_address_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ICD Table 6-3 (FR-4.10, FR-4.11): one row per placed order. Totals are
-- snapshots taken at confirmation and never change.
CREATE TABLE orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Logical reference to auth.users.id; NULL for a guest order (FR-3.7),
    -- which never appears in order history (FR-1.19, FR-1.20, ICD §9.3).
    user_id UUID,
    shipping_address_id UUID NOT NULL REFERENCES order_shipping_addresses (id),
    -- The recipient of every order email (ICD §5.8).
    contact_email TEXT NOT NULL,
    -- FR-4.14, Table 6-6: current order status.
    status TEXT NOT NULL DEFAULT 'PLACED' CHECK (status IN ('PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED')),
    subtotal NUMERIC(12, 2) NOT NULL CHECK (subtotal >= 0),
    tax NUMERIC(12, 2) NOT NULL CHECK (tax >= 0),
    shipping_fee NUMERIC(12, 2) NOT NULL CHECK (shipping_fee >= 0),
    total NUMERIC(12, 2) NOT NULL CHECK (total >= 0),
    currency CHAR(3) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- Set on every status transition.
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (total = subtotal + tax + shipping_fee)
);
-- FR-1.20: a user's past orders, newest first.
CREATE INDEX orders_user_created_idx ON orders (user_id, created_at DESC);
CREATE INDEX orders_shipping_address_idx ON orders (shipping_address_id);

-- ICD Table 6-4: product_id is a logical reference to search.products.id
-- (no foreign key, SDD §3.3). product_name and unit_price are copied from the
-- cart line and never change (SRS §3.4, TC-DB-004). position keeps the
-- cart's line order; line_total is quantity x unit_price (Table 6-7), stored
-- with the snapshot.
CREATE TABLE order_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    product_id UUID NOT NULL,
    product_name TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity >= 1),
    unit_price NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
    line_total NUMERIC(12, 2) NOT NULL CHECK (line_total >= 0),
    UNIQUE (order_id, position)
);

-- ICD §5.2 (FR-4.14): append-only audit of every lifecycle transition;
-- from_status is NULL for the initial PLACED entry.
CREATE TABLE order_status_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    from_status TEXT CHECK (from_status IN ('PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED')),
    to_status TEXT NOT NULL CHECK (to_status IN ('PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED')),
    reason TEXT,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX order_status_history_order_idx ON order_status_history (order_id, changed_at);

-- ICD Table 6-5 (FR-4.7, FR-4.8): the payment authorized for an order.
-- AUTHORIZED at confirmation, VOIDED on cancellation; no capture in this
-- release. card_brand and card_last4 are display attributes and the only card
-- data stored: no card number, CVV, expiry date, or payment token (SRS
-- §3.6.3, ICD §9.2).
CREATE TABLE payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    gateway_reference TEXT NOT NULL,
    method TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('AUTHORIZED', 'VOIDED')),
    amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
    card_brand TEXT,
    card_last4 CHAR(4) CHECK (card_last4 ~ '^[0-9]{4}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX payments_order_idx ON payments (order_id);

-- ICD §9.6: CHK-EXT-05's Idempotency-Key. Written only for a successful
-- confirmation, inside the §4.3 transaction, so response_status is always
-- 201 and response_body is the original confirmation. identity_ref and
-- request_hash are SHA-256 hashes of the caller identity and request body.
-- Rows expire after 24 hours.
CREATE TABLE idempotency_keys (
    key UUID PRIMARY KEY,
    identity_ref TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    response_status INTEGER NOT NULL CHECK (response_status = 201),
    response_body JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '24 hours'
);
