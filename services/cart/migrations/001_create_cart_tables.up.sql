-- Cart Service schema "cart" (Cart Service ICD v1.2 §5.2, Tables 6-2/6-3;
-- SRS v1.2 §3.4; SDD v1.2 §3.2). Applied by the service's migration runner
-- (packages/shared/src/migrations.ts) with search_path = cart.
-- The Checkout/Order Service's order-placement transaction locks and clears a
-- cart directly (cart.carts, cart.cart_items; Cart ICD §5.2, §5.4); nothing
-- else outside this service touches these tables.

-- SRS §3.4 Carts, ICD Table 6-3. A cart belongs to either a registered user
-- (the access token's `sub`, a logical reference to auth.users.id with no
-- foreign key, SDD §3.3) or a guest, identified by the SHA-256 of their
-- X-Cart-Session-Token (the token itself is never stored).
-- FR-3.5: a user's persistent cart. FR-3.6: a guest's cart, which lapses
-- after GUEST_CART_TTL_SECONDS of inactivity (expires_at, extended on every
-- use). status: CONVERTED by the order (FR-3.10, FR-3.11), MERGED into a
-- user's cart at login (ICD §4.1, FR-3.12), EXPIRED when a guest cart lapses.
CREATE TABLE carts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID,
    session_token_hash TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CONVERTED', 'MERGED', 'EXPIRED')),
    -- Guest carts only: pushed forward on every use, EXPIRED once passed.
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((user_id IS NULL) <> (session_token_hash IS NULL))
);
-- At most one ACTIVE cart per registered user; a CONVERTED one is history
-- (FR-3.5).
CREATE UNIQUE INDEX carts_active_user_idx ON carts (user_id) WHERE status = 'ACTIVE';

-- SRS §3.4 Cart_Items, ICD Table 6-2, unique on (cart_id, product_id).
-- FR-3.1-FR-3.4: the cart's line items, quantities, and snapshots.
-- product_id is a logical reference to search.products.id with no foreign
-- key (SDD §3.3): the Cart Service checks it through PCAT-INT-01.
CREATE TABLE cart_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cart_id UUID NOT NULL REFERENCES carts (id) ON DELETE CASCADE,
    product_id UUID NOT NULL,
    -- Snapshotted from the catalog when the product is first added; returned
    -- as `name` (ICD Table 6-2).
    product_name_snapshot TEXT NOT NULL,
    unit_price_snapshot NUMERIC(12, 2) NOT NULL CHECK (unit_price_snapshot >= 0),
    quantity INTEGER NOT NULL CHECK (quantity >= 1),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (cart_id, product_id)
);
