import { runTag } from './customers.ts';
import { psql, psqlValue } from './kube.ts';
import { state, update } from './state.ts';

// The catalog's data-management path for the FQT (fqt/README.md, "How Some
// Steps Work"): psql against search.products, used to create the controlled
// products (P-LOW, P-RACE, P-PRICE, ...) and to change prices and inventory
// mid-run (C-30, C-31, D-11, E-36, E-40).

/** The sample catalog's fixed IDs (product-search migration 002). */
export const SAMPLE = {
  bananas: '00000000-0000-4000-b000-000000000001',
  apples: '00000000-0000-4000-b000-000000000002',
  strawberries: '00000000-0000-4000-b000-000000000003', // inventory 0
  carrots: '00000000-0000-4000-b000-000000000004',
  milk: '00000000-0000-4000-b000-000000000006',
  cheddar: '00000000-0000-4000-b000-000000000008',
  sourdough: '00000000-0000-4000-b000-000000000010',
} as const;

export const CATEGORIES = {
  produce: '00000000-0000-4000-a000-000000000001',
  fruits: '00000000-0000-4000-a000-000000000002',
  vegetables: '00000000-0000-4000-a000-000000000003',
  dairy: '00000000-0000-4000-a000-000000000004',
} as const;

/** A SQL string literal. */
export function lit(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

let counter = 0;

/** Inserts a product and returns its ID. */
export function createProduct(p: {
  name: string;
  price: string;
  inventory: number;
  brand?: string;
  description?: string;
  categoryId?: string;
}): string {
  counter += 1;
  const sku = `FQT-${runTag()}-${counter}-${Date.now() % 100000}`;
  const rows = psql(
    `INSERT INTO search.products (sku, name, description, price, brand, category_id, inventory_count)
     VALUES (${lit(sku)}, ${lit(p.name)}, ${lit(p.description ?? `FQT test product ${p.name}`)}, ${p.price},
             ${lit(p.brand ?? 'FqtBrand')}, ${lit(p.categoryId ?? CATEGORIES.fruits)}, ${p.inventory})
     RETURNING id;`,
  );
  return rows[0]![0]!;
}

/**
 * The run's product under `label` (e.g. P-RACE), created with these values
 * the first time. A later call with `reset` puts the price and inventory back.
 */
export function namedProduct(
  label: string,
  p: { price: string; inventory: number; name?: string },
  options: { reset?: boolean } = {},
): string {
  let id = state().products[label];
  // A product from an earlier part of this run is gone once that run's
  // cleanup has removed it (removeTestProducts); make a new one.
  if (id && psql(`SELECT 1 FROM search.products WHERE id = ${lit(id)};`, { readOnly: true }).length === 0) id = undefined;
  if (!id) {
    id = createProduct({ name: p.name ?? `FQT ${label} ${runTag()}`, price: p.price, inventory: p.inventory });
    update((s) => {
      s.products[label] = id!;
    });
  } else if (options.reset) {
    setInventory(id, p.inventory);
    setPrice(id, p.price);
  }
  return id;
}

/**
 * Removes every product the driver created (SKU "FQT-…"), so the storefront
 * shows only the real catalog again. Their pictures go with them; the test
 * shoppers' cart lines for them are removed too. Orders keep their own copy
 * of each item's name and price, so past orders still display. Returns how
 * many products were removed.
 */
export function removeTestProducts(): number {
  const rows = psql(
    `DELETE FROM cart.cart_items WHERE product_id IN (SELECT id FROM search.products WHERE sku LIKE 'FQT-%');
     WITH gone AS (DELETE FROM search.products WHERE sku LIKE 'FQT-%' RETURNING 1) SELECT count(*) FROM gone;`,
  );
  return Number(rows.at(-1)?.[0] ?? 0);
}

export function setInventory(productId: string, count: number): void {
  psql(`UPDATE search.products SET inventory_count = ${count}, updated_at = now() WHERE id = ${lit(productId)};`);
}

export function setPrice(productId: string, price: string): void {
  psql(`UPDATE search.products SET price = ${price}, updated_at = now() WHERE id = ${lit(productId)};`);
}

export function inventory(productId: string): number {
  return Number(psqlValue(`SELECT inventory_count FROM search.products WHERE id = ${lit(productId)};`));
}
