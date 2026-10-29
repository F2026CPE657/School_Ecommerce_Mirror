-- Reverses 001_create_auth_tables.up.sql. Destroys every account.
DROP TABLE IF EXISTS auth_failure_counters;
DROP TABLE IF EXISTS refresh_tokens;
DROP TABLE IF EXISTS password_reset_tokens;
DROP TABLE IF EXISTS email_verification_tokens;
DROP TABLE IF EXISTS addresses;
DROP TABLE IF EXISTS users;
