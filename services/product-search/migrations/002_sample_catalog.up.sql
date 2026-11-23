-- Sample catalog (formerly seeded by .devcontainer/initdb.sql): the
-- categories, products, and images the service READMEs, the dev deployment,
-- and the tests refer to. Applied in every environment, like the old seed;
-- remove this migration's effect with its .down.sql.

-- Fixed IDs so tests and docs can refer to them.
INSERT INTO categories (id, name, parent_category_id) VALUES
    ('00000000-0000-4000-a000-000000000001', 'Produce', NULL),
    ('00000000-0000-4000-a000-000000000002', 'Fruits', '00000000-0000-4000-a000-000000000001'),
    ('00000000-0000-4000-a000-000000000003', 'Vegetables', '00000000-0000-4000-a000-000000000001'),
    ('00000000-0000-4000-a000-000000000004', 'Dairy', NULL),
    ('00000000-0000-4000-a000-000000000005', 'Milk', '00000000-0000-4000-a000-000000000004'),
    ('00000000-0000-4000-a000-000000000006', 'Cheese', '00000000-0000-4000-a000-000000000004'),
    ('00000000-0000-4000-a000-000000000007', 'Bakery', NULL);

INSERT INTO products (id, sku, name, description, price, brand, category_id, inventory_count, is_featured) VALUES
    ('00000000-0000-4000-b000-000000000001', 'PRD-0001', 'Organic Bananas', 'A bunch of ripe organic bananas, about 2 lbs.', 0.69, 'FreshFarms', '00000000-0000-4000-a000-000000000002', 150, TRUE),
    ('00000000-0000-4000-b000-000000000002', 'PRD-0002', 'Honeycrisp Apples', 'Crisp, sweet apples sold by the pound.', 2.49, 'FreshFarms', '00000000-0000-4000-a000-000000000002', 80, FALSE),
    ('00000000-0000-4000-b000-000000000003', 'PRD-0003', 'Strawberries', 'One pound clamshell of fresh strawberries.', 3.99, 'BerryGood', '00000000-0000-4000-a000-000000000002', 0, TRUE),
    ('00000000-0000-4000-b000-000000000004', 'PRD-0004', 'Baby Carrots', 'Peeled and washed baby carrots, 1 lb bag.', 1.29, 'GreenValley', '00000000-0000-4000-a000-000000000003', 60, FALSE),
    ('00000000-0000-4000-b000-000000000005', 'PRD-0005', 'Broccoli Crowns', 'Fresh broccoli crowns sold by the pound.', 1.99, 'GreenValley', '00000000-0000-4000-a000-000000000003', 45, FALSE),
    ('00000000-0000-4000-b000-000000000006', 'PRD-0006', 'Whole Milk', 'One gallon of vitamin D whole milk.', 3.49, 'DairyPure', '00000000-0000-4000-a000-000000000005', 30, TRUE),
    ('00000000-0000-4000-b000-000000000007', 'PRD-0007', 'Oat Milk', 'Half gallon of original oat milk, dairy free.', 4.29, 'Oatly', '00000000-0000-4000-a000-000000000005', 25, FALSE),
    ('00000000-0000-4000-b000-000000000008', 'PRD-0008', 'Sharp Cheddar Cheese', 'Aged sharp cheddar, 8 oz block.', 4.99, 'Tillamook', '00000000-0000-4000-a000-000000000006', 40, FALSE),
    ('00000000-0000-4000-b000-000000000009', 'PRD-0009', 'Fresh Mozzarella', 'Soft fresh mozzarella ball, 8 oz.', 5.49, 'BelGioioso', '00000000-0000-4000-a000-000000000006', 0, FALSE),
    ('00000000-0000-4000-b000-000000000010', 'PRD-0010', 'Sourdough Bread', 'Crusty artisan sourdough loaf, baked daily.', 5.99, 'CityBakery', '00000000-0000-4000-a000-000000000007', 20, TRUE),
    ('00000000-0000-4000-b000-000000000011', 'PRD-0011', 'Banana Nut Muffins', 'Four pack of banana nut muffins.', 6.49, 'CityBakery', '00000000-0000-4000-a000-000000000007', 12, FALSE);

-- Photos in the web page's services/web/public/images/products/ (served at
-- /images/products/<file>). Sharp Cheddar Cheese (0008) and Banana Nut
-- Muffins (0011) have none yet; the page shows its shared "no image" picture.
INSERT INTO product_images (product_id, url, sort_order) VALUES
    ('00000000-0000-4000-b000-000000000001', '/images/products/banana.jpeg', 0),
    ('00000000-0000-4000-b000-000000000002', '/images/products/honeycrispapple.jpeg', 0),
    ('00000000-0000-4000-b000-000000000003', '/images/products/strawberry.jpeg', 0),
    ('00000000-0000-4000-b000-000000000004', '/images/products/babycarrot.jpeg', 0),
    ('00000000-0000-4000-b000-000000000005', '/images/products/broccolicrown.jpeg', 0),
    ('00000000-0000-4000-b000-000000000006', '/images/products/wholemilk.jpeg', 0),
    ('00000000-0000-4000-b000-000000000007', '/images/products/oatmilk.jpeg', 0),
    ('00000000-0000-4000-b000-000000000009', '/images/products/mozarella.jpeg', 0),
    ('00000000-0000-4000-b000-000000000010', '/images/products/sourdoughbread.jpeg', 0);
