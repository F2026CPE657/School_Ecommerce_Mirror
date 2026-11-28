-- Ten more products: chocolates, sodas, and a snack, in two new top-level
-- categories (Snacks > Chocolate, Beverages > Soda). Applied on top of the
-- sample catalog (002) without touching existing rows, so a running
-- deployment keeps its accounts, carts, orders, and stock levels.
-- No photos yet: the web page shows its shared placeholder image. To add one,
-- put the file in services/web/public/images/products/ and add a
-- product_images row in a later migration.

INSERT INTO categories (id, name, parent_category_id) VALUES
    ('00000000-0000-4000-a000-000000000008', 'Snacks', NULL),
    ('00000000-0000-4000-a000-000000000009', 'Chocolate', '00000000-0000-4000-a000-000000000008'),
    ('00000000-0000-4000-a000-000000000010', 'Beverages', NULL),
    ('00000000-0000-4000-a000-000000000011', 'Drinks', '00000000-0000-4000-a000-000000000010');

INSERT INTO products (id, sku, name, description, price, brand, category_id, inventory_count, is_featured) VALUES
    -- Chocolate
    ('00000000-0000-4000-b000-000000000012', 'PRD-0012', 'Dark Chocolate Bar', 'Smooth 70% cacao dark chocolate, 3.5 oz bar.', 3.49, 'Cocoa Ridge', '00000000-0000-4000-a000-000000000009', 60, TRUE),
    ('00000000-0000-4000-b000-000000000013', 'PRD-0013', 'Sea Salt Caramel Chocolates', 'Dark chocolate squares filled with sea salt caramel, 5 oz bag.', 4.99, 'Cocoa Ridge', '00000000-0000-4000-a000-000000000009', 40, FALSE),
    ('00000000-0000-4000-b000-000000000014', 'PRD-0014', 'Hazelnut Praline Truffles', 'Assorted hazelnut praline chocolate truffles, box of 12.', 9.99, 'Maison Velours', '00000000-0000-4000-a000-000000000009', 15, FALSE),
    ('00000000-0000-4000-b000-000000000015', 'PRD-0015', 'Peanut Butter Cups', 'Chocolate cups with creamy peanut butter centers, 6 pack.', 2.79, 'Nutty Delight', '00000000-0000-4000-a000-000000000009', 0, FALSE),
    -- Soda
    ('00000000-0000-4000-b000-000000000016', 'PRD-0016', 'Classic Cola 12-Pack', 'Classic cola soda, twelve 12 fl oz cans.', 6.99, 'FizzWorks', '00000000-0000-4000-a000-000000000011', 70, TRUE),
    ('00000000-0000-4000-b000-000000000017', 'PRD-0017', 'Lemon-Lime Soda', 'Crisp, caffeine-free lemon-lime soda, 2 liter bottle.', 2.29, 'FizzWorks', '00000000-0000-4000-a000-000000000011', 45, FALSE),
    ('00000000-0000-4000-b000-000000000018', 'PRD-0018', 'Assorted Juice 5-pack', 'Assortment of different flavored juice made from fresh fruits', 5.49, 'Yummy Hydration', '00000000-0000-4000-a000-000000000011', 30, FALSE),
    ('00000000-0000-4000-b000-000000000019', 'PRD-0019', 'Ginger Ale 12-Pack', 'Dry ginger ale made with real ginger, twelve 12 fl oz cans.', 6.49, 'Barrel House', '00000000-0000-4000-a000-000000000011', 25, FALSE),
    ('00000000-0000-4000-b000-000000000020', 'PRD-0020', 'Orange Juice', 'Fresh orange juice', 4.79, 'Citrus Pop', '00000000-0000-4000-a000-000000000011', 8, FALSE),
    -- Snacks
    ('00000000-0000-4000-b000-000000000021', 'PRD-0021', 'Sea Salt Kettle Chips', 'Kettle-cooked potato chips with sea salt, 8 oz bag.', 3.79, 'CrunchCo', '00000000-0000-4000-a000-000000000008', 50, FALSE);
