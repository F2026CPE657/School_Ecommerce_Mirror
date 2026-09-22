-- Add columns (no raw_attributes)
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS brand TEXT,
  ADD COLUMN IF NOT EXISTS size TEXT,
  ADD COLUMN IF NOT EXISTS category_manual TEXT,
  ADD COLUMN IF NOT EXISTS category_auto TEXT,
  ADD COLUMN IF NOT EXISTS description_manual TEXT,
  ADD COLUMN IF NOT EXISTS description_auto TEXT,
  ADD COLUMN IF NOT EXISTS meta_title_manual TEXT,
  ADD COLUMN IF NOT EXISTS meta_title_auto TEXT,
  ADD COLUMN IF NOT EXISTS meta_description_manual TEXT,
  ADD COLUMN IF NOT EXISTS meta_description_auto TEXT,
  ADD COLUMN IF NOT EXISTS auto_gen_time_ms INTEGER,
  ADD COLUMN IF NOT EXISTS auto_input_tokens INTEGER,
  ADD COLUMN IF NOT EXISTS auto_output_tokens INTEGER;

-- Seed data with plain brand/size columns instead of JSON
INSERT INTO products (item_name, price, brand, size) VALUES
('Organic Bananas', 1.29, 'Nature''s Best', '1 lb'),
('Whole Milk 1 Gallon', 3.49, 'Farmside Dairy', '1 gallon'),
('Sourdough Bread Loaf', 4.99, 'Baker''s Row', '24 oz'),
('Cheddar Cheese Block', 5.49, 'Green Valley', '8 oz'),
('Frozen Mixed Berries', 6.99, 'Cold Harvest', '16 oz'),
('Free-Range Eggs', 4.29, 'Sunrise Farms', '12 count'),
('Basmati Rice 5lb', 8.99, 'Golden Grain', '5 lb'),
('Extra Virgin Olive Oil', 12.99, 'Mediterra', '500ml');

UPDATE products
SET 
  category_manual = 'Produce',
  description_manual = 'Organically grown, sweet, and perfectly ripe bananas. Ideal for snacking, smoothies, or baking.',
  meta_title_manual = 'Buy fresh Organic Bananas | Nature''s Best',
  meta_description_manual = 'Shop fresh Nature''s Best Organic Bananas (1 lb). Perfect for healthy snacking, daily baking, and morning smoothies. Order fresh produce online today!'
WHERE item_name = 'Organic Bananas';

UPDATE products
SET 
  category_manual = 'Dairy & Eggs',
  description_manual = 'Rich, creamy, and wholesome Grade A whole milk packed with essential nutrients and calcium.',
  meta_title_manual = 'Farmside Dairy Whole Milk 1 Gallon | Fresh Dairy',
  meta_description_manual = 'Get fresh Farmside Dairy Whole Milk (1 Gallon) delivered. Rich, wholesome Grade A milk perfect for drinking, cereal, cooking, and baking.'
WHERE item_name = 'Whole Milk 1 Gallon';

UPDATE products
SET 
  category_manual = 'Bakery',
  description_manual = 'Artisanal 24 oz sourdough bread loaf featuring a crisp outer crust and a chewy, tangy interior.',
  meta_title_manual = 'Fresh Sourdough Bread Loaf 24 oz | Baker''s Row',
  meta_description_manual = 'Order fresh Baker''s Row Sourdough Bread Loaf (24 oz). Artisanal tangy sourdough loaf baked to perfection with a crisp crust. Great for sandwiches!'
WHERE item_name = 'Sourdough Bread Loaf';

UPDATE products
SET 
  category_manual = 'Dairy & Eggs',
  description_manual = 'Sharp and creamy cheddar cheese block made from high-quality milk. Ideal for slicing, melting, or cheese boards.',
  meta_title_manual = 'Green Valley Cheddar Cheese Block 8 oz | Premium Cheese',
  meta_description_manual = 'Shop Green Valley Cheddar Cheese Block (8 oz). High-quality, creamy, and flavorful cheddar perfect for melting, slicing, and everyday snacking.'
WHERE item_name = 'Cheddar Cheese Block';

UPDATE products
SET 
  category_manual = 'Frozen Foods',
  description_manual = 'Flash-frozen mix of sweet, ripe strawberries, blueberries, and raspberries. Great for smoothies, yogurt, and desserts.',
  meta_title_manual = 'Cold Harvest Frozen Mixed Berries 16 oz | Frozen Fruit',
  meta_description_manual = 'Buy Cold Harvest Frozen Mixed Berries (16 oz). A delicious frozen blend of strawberries, blueberries, and raspberries for smoothies and baking.'
WHERE item_name = 'Frozen Mixed Berries';

UPDATE products
SET 
  category_manual = 'Dairy & Eggs',
  description_manual = 'One dozen farm-fresh eggs sourced from free-range chickens given space to roam.',
  meta_title_manual = 'Sunrise Farms Free-Range Eggs 12 Count | Fresh Eggs',
  meta_description_manual = 'Get Sunrise Farms Free-Range Eggs (12 count). Farm-fresh, high-quality eggs from cage-free chickens. Order fresh eggs online today!'
WHERE item_name = 'Free-Range Eggs';

UPDATE products
SET 
  category_manual = 'Pantry',
  description_manual = 'Long-grain, aromatic Basmati rice. Perfectly fluffy texture, ideal for biryanis, pilafs, and daily meals.',
  meta_title_manual = 'Golden Grain Basmati Rice 5lb | Premium Long-Grain Rice',
  meta_description_manual = 'Buy Golden Grain Basmati Rice (5 lb). Fragrant, long-grain aromatic rice that cooks up fluffy and separate every time. Perfect for your favorite meals.'
WHERE item_name = 'Basmati Rice 5lb';

UPDATE products
SET 
  category_manual = 'Pantry',
  description_manual = 'Cold-pressed Mediterranean extra virgin olive oil. Perfect for dressing salads, dipping bread, or light cooking.',
  meta_title_manual = 'Mediterra Extra Virgin Olive Oil 500ml | Cold-Pressed EVOO',
  meta_description_manual = 'Shop Mediterra Extra Virgin Olive Oil (500ml). Premium cold-pressed Mediterranean EVOO for rich flavor in cooking, salad dressings, and marinades.'
WHERE item_name = 'Extra Virgin Olive Oil';