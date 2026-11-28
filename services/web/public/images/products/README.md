# Product images

Served by the web page at `/images/products/<file>` (Vite serves `services/web/public/` at the site root in development and copies it into `dist/` for the built site).

- **Product photos:** each file is linked to its product by a `product_images` row in a Product Search migration (`services/product-search/migrations/`). File names are case-sensitive.

  | Product | File | Linked in |
  |---|---|---|
  | Organic Bananas | `banana.jpeg` | 002 |
  | Honeycrisp Apples | `honeycrispapple.jpeg` | 002 |
  | Strawberries | `strawberry.jpeg` | 002 |
  | Baby Carrots | `babycarrot.jpeg` | 002 |
  | Broccoli Crowns | `broccolicrown.jpeg` | 002 |
  | Whole Milk | `wholemilk.jpeg` | 002 |
  | Oat Milk | `oatmilk.jpeg` | 002 |
  | Fresh Mozzarella | `mozarella.jpeg` | 002 |
  | Sourdough Bread | `sourdoughbread.jpeg` | 002 |
  | Dark Chocolate Bar | `darkchocolate.jpg` | 004 |
  | Sea Salt Caramel Chocolates | `seasaltcaramel.jpg` | 004 |
  | Hazelnut Praline Truffles | `hazelnutpraline-2.jpg` | 004 |
  | Peanut Butter Cups | `peanutbuttercup.jpg` | 004 |
  | Lemon-Lime Soda | `lemonsoda.jpg` | 004 |
  | Assorted Juice 5-pack | `assortedjuice.jpg` | 004 |
  | Ginger Ale 12-Pack | `gingerale.jpg` | 004 |
  | Orange Juice | `Orangejuice.jpg` | 004 |
  | Sea Salt Kettle Chips | `kettlechips.jpg` | 004 |
  | Sharp Cheddar Cheese, Banana Nut Muffins, Classic Cola 12-Pack | none yet | |

  To add a photo: put the file here, then add its `product_images` row in a **new** migration (`005_…up.sql` plus a `.down.sql`); don't edit one that has already run. `npm run integrate:keep` applies it without resetting the database.
- **`placeholder.svg`:** the shared image shown for every product that has no photo, or whose photo fails to load (`PLACEHOLDER_IMAGE` and `ProductImage` in `src/App.tsx`).
- **`noimage.jpg`:** not used by the page.

Only add images you're allowed to use (your own, or free-licence ones), and keep them small: about 800×600 px JPEG or WebP is plenty.
