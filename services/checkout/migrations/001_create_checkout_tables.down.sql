-- Reverses 001_create_checkout_tables.up.sql. Destroys every order.
DROP TABLE IF EXISTS idempotency_keys;
DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS order_status_history;
DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS order_shipping_addresses;
DROP TABLE IF EXISTS checkout_sessions;
