-- Generated via in-browser Gemini
-- Modified by Nathan
-- .devcontainer/initdb.sql
-- Database-level setup only (SDD v1.2 §2.3; SRS v1.2 §3.4): extensions and
-- database settings. Every table lives in a schema owned by one service
-- (auth, search, cart, checkout) and is created by that service's own
-- versioned up/down migrations (services/<service>/migrations), which each
-- service applies when it starts (packages/shared/src/migrations.ts) and
-- `npm run db:migrate` applies on demand. The sample catalog is the Product
-- Search Service's migration 002_sample_catalog.

-- Fuzzy (trigram) text search for GET /products (ICD PCAT-EXT-01), used by
-- the search schema's trigram indexes and queries.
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
