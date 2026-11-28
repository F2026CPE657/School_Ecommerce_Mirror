-- Photos for the products added in 003_more_products, plus the renames made
-- to 003 after it had already run on existing databases.
--
-- 1. Renames. 003 was edited after some databases had applied it (Soda ->
--    Drinks, Root Beer -> Assorted Juice, Orange Soda -> Orange Juice, and the
--    chocolate bar's name). A migration never runs twice, so those databases
--    still have the old rows; these updates bring them in line. On a fresh
--    database 003 already has the new values and they change nothing.
UPDATE categories SET name = 'Drinks', updated_at = now()
WHERE id = '00000000-0000-4000-a000-000000000011';

UPDATE products SET name = 'Dark Chocolate Bar', updated_at = now()
WHERE id = '00000000-0000-4000-b000-000000000012';

UPDATE products SET
    name = 'Assorted Juice 5-pack',
    description = 'Assortment of different flavored juice made from fresh fruits',
    brand = 'Yummy Hydration',
    updated_at = now()
WHERE id = '00000000-0000-4000-b000-000000000018';

UPDATE products SET name = 'Orange Juice', description = 'Fresh orange juice', updated_at = now()
WHERE id = '00000000-0000-4000-b000-000000000020';

-- 2. Photos, in the web page's services/web/public/images/products/ (served
--    at /images/products/<file>). File names are case-sensitive. Classic Cola
--    12-Pack (0016) has no photo yet; the page shows its shared placeholder.
INSERT INTO product_images (product_id, url, sort_order) VALUES
    ('00000000-0000-4000-b000-000000000012', '/images/products/darkchocolate.jpg', 0),
    ('00000000-0000-4000-b000-000000000013', '/images/products/seasaltcaramel.jpg', 0),
    ('00000000-0000-4000-b000-000000000014', '/images/products/hazelnutpraline-2.jpg', 0),
    ('00000000-0000-4000-b000-000000000015', '/images/products/peanutbuttercup.jpg', 0),
    ('00000000-0000-4000-b000-000000000017', '/images/products/lemonsoda.jpg', 0),
    ('00000000-0000-4000-b000-000000000018', '/images/products/assortedjuice.jpg', 0),
    ('00000000-0000-4000-b000-000000000019', '/images/products/gingerale.jpg', 0),
    ('00000000-0000-4000-b000-000000000020', '/images/products/Orangejuice.jpg', 0),
    ('00000000-0000-4000-b000-000000000021', '/images/products/kettlechips.jpg', 0);
