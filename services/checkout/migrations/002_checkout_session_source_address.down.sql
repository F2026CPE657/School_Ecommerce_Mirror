-- Reverses 002_checkout_session_source_address.up.sql.
ALTER TABLE checkout_sessions DROP COLUMN IF EXISTS source_address_id;
