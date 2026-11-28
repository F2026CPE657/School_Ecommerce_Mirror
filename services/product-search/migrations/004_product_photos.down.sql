-- Reverses 004_product_photos.up.sql: removes the photos it linked. The
-- renames are left in place, since they match the current 003.
DELETE FROM product_images WHERE (product_id, url) IN (
    ('00000000-0000-4000-b000-000000000012', '/images/products/darkchocolate.jpg'),
    ('00000000-0000-4000-b000-000000000013', '/images/products/seasaltcaramel.jpg'),
    ('00000000-0000-4000-b000-000000000014', '/images/products/hazelnutpraline-2.jpg'),
    ('00000000-0000-4000-b000-000000000015', '/images/products/peanutbuttercup.jpg'),
    ('00000000-0000-4000-b000-000000000017', '/images/products/lemonsoda.jpg'),
    ('00000000-0000-4000-b000-000000000018', '/images/products/assortedjuice.jpg'),
    ('00000000-0000-4000-b000-000000000019', '/images/products/gingerale.jpg'),
    ('00000000-0000-4000-b000-000000000020', '/images/products/Orangejuice.jpg'),
    ('00000000-0000-4000-b000-000000000021', '/images/products/kettlechips.jpg')
);
