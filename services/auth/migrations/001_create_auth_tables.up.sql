-- Auth Service schema "auth" (Auth Service ICD v1.2 §4.2, Tables 5-4/5-5;
-- SRS v1.2 §3.4; SDD v1.2 §3.2). Applied by the service's migration runner
-- (packages/shared/src/migrations.ts) with search_path = auth.
-- Owned and accessed exclusively by the Auth Service; no other service may
-- query these tables directly.

-- SRS §3.4 Users, ICD Table 5-4. FR-1.1: registration fields. FR-1.3: unique
-- email. FR-1.6: email_verified. FR-1.15: profile (display_name,
-- contact_phone). SRS §3.6.3: a password hash, never the password.
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Stored lower-cased, so uniqueness is case-insensitive.
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    -- Table 5-4: 1-100 characters.
    display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 100),
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    contact_phone TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- SRS §3.4 Addresses, ICD Table 5-5. FR-1.16: saved shipping addresses.
-- FR-4.4: selectable at checkout. Order address snapshots live in the
-- Checkout Service's order_shipping_addresses, never here.
CREATE TABLE addresses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    line1 TEXT NOT NULL,
    line2 TEXT,
    city TEXT NOT NULL,
    region TEXT NOT NULL,
    postal_code TEXT NOT NULL,
    -- Table 5-5: ISO 3166-1 alpha-2 code (stored upper-case).
    country TEXT NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX addresses_user_id_idx ON addresses (user_id);

-- `token` holds the SHA-256 of the token that was emailed, never the token
-- itself, so a database leak doesn't hand out usable links.
-- FR-1.5, FR-1.6: time-limited email-verification tokens.
CREATE TABLE email_verification_tokens (
    token TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ
);

-- FR-1.17, FR-1.18: time-limited, single-use password-reset tokens (hashed
-- like the verification tokens).
CREATE TABLE password_reset_tokens (
    token TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ
);

-- FR-1.9, FR-1.11: refresh tokens and their lifetime. FR-1.22: revoked on
-- logout.
CREATE TABLE refresh_tokens (
    jti UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    issued_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ
);
CREATE INDEX refresh_tokens_user_id_idx ON refresh_tokens (user_id);

-- ICD §4.2: one row per key, "account:<normalized email>" and
-- "ip:<source ip>", so login failures are tracked per account AND per source
-- IP; source_ip is the last IP seen for the row.
-- FR-1.14: lock after three consecutive failures, for a cool-down period.
CREATE TABLE auth_failure_counters (
    account_key TEXT PRIMARY KEY,
    source_ip TEXT,
    failure_count INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ
);
