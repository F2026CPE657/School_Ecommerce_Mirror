# Product images

Served by the web page at `/images/products/<file>` (Vite serves `services/web/public/` at the site root in development and copies it into `dist/` for the built site).

- **Product photos:** each file is named by the link in Product Search's sample catalog (`services/product-search/migrations/002_sample_catalog.up.sql`, table `product_images`):

  | Product | File |
  |---|---|
  | Organic Bananas | `banana.jpeg` |
  | Honeycrisp Apples | `honeycrispapple.jpeg` |
  | Strawberries | `strawberry.jpeg` |
  | Baby Carrots | `babycarrot.jpeg` |
  | Broccoli Crowns | `broccolicrown.jpeg` |
  | Whole Milk | `wholemilk.jpeg` |
  | Oat Milk | `oatmilk.jpeg` |
  | Fresh Mozzarella | `mozarella.jpeg` |
  | Sourdough Bread | `sourdoughbread.jpeg` |
  | Sharp Cheddar Cheese, Banana Nut Muffins | none yet |

  To add a photo: put the file here and add a row for the product to `product_images` in that migration (then recreate the database: `npm run db:reset`, or `npm run integrate:down` and `npm run integrate`).
- **`placeholder.svg`:** the shared image shown for every product that has no photo, or whose photo fails to load (`PLACEHOLDER_IMAGE` and `ProductImage` in `src/App.tsx`).
- **`noimage.jpg`:** not used by the page.

Only add images you're allowed to use (your own, or free-licence ones), and keep them small: about 800×600 px JPEG or WebP is plenty.
