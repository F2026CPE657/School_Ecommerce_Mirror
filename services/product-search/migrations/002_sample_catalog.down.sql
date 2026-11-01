-- Reverses 002_sample_catalog.up.sql: removes the sample catalog rows by
-- their fixed IDs (images go with their products).
DELETE FROM products WHERE id::text LIKE '00000000-0000-4000-b000-%';
DELETE FROM categories WHERE id::text LIKE '00000000-0000-4000-a000-%' AND parent_category_id IS NOT NULL;
DELETE FROM categories WHERE id::text LIKE '00000000-0000-4000-a000-%';
