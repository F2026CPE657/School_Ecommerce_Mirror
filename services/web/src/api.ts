/**
 * The page's calls to the backend. Everything goes through the API gateway
 * under /api on the page's own origin, never straight to a service.
 *
 * The gateway doesn't forward /api/products to the Product Search Service
 * yet, so the page uses `stubSearchProducts` for now (see src/main.tsx).
 * `searchProducts` is the real call, ready for when it does.
 */

/** A product as listed in search results (OpenAPI ProductSummary). */
export interface ProductSummary {
  id: string;
  sku: string;
  name: string;
  /** Decimal string with two places, e.g. "4.99". */
  price: string;
  brand: string;
  primaryImageUrl: string | null;
  availability: 'IN_STOCK' | 'OUT_OF_STOCK';
}

/** A page of search results (OpenAPI PaginatedProducts). */
export interface PaginatedProducts {
  items: ProductSummary[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

/** What the search page can ask for; a subset of ICD PCAT-EXT-01's parameters. */
export interface ProductSearch {
  query?: string;
  page?: number;
  pageSize?: number;
}

/** Searches the catalog. The page takes one of these so tests can swap it out. */
export type SearchProducts = (search: ProductSearch) => Promise<PaginatedProducts>;

/** A non-2xx answer from the API, carrying its error code (e.g. VALIDATION_ERROR). */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, code: string | undefined, message: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

/** GET /api/products (ICD PCAT-EXT-01, routed by the gateway). */
export async function searchProducts(
  search: ProductSearch,
  fetchFn: typeof fetch = fetch,
): Promise<PaginatedProducts> {
  const params = new URLSearchParams();
  if (search.query) params.set('query', search.query);
  if (search.page !== undefined) params.set('page', String(search.page));
  if (search.pageSize !== undefined) params.set('pageSize', String(search.pageSize));

  const res = await fetchFn(`/api/products?${params}`);
  if (!res.ok) {
    // Errors have the shared shape { error: { code, message } }, but a proxy
    // in between may answer with something else.
    const body = (await res.json().catch(() => undefined)) as
      | { error?: { code?: string; message?: string } }
      | undefined;
    throw new ApiRequestError(
      res.status,
      body?.error?.code,
      body?.error?.message ?? `Search failed (HTTP ${res.status})`,
    );
  }
  return (await res.json()) as PaginatedProducts;
}

/**
 * The sample catalog from .devcontainer/initdb.sql, so the stub shows the same
 * products the real service will.
 */
export const STUB_PRODUCTS: readonly (ProductSummary & { description: string })[] = [
  stub(1, 'Organic Bananas', 'A bunch of ripe organic bananas, about 2 lbs.', '0.69', 'FreshFarms', 150, true),
  stub(2, 'Honeycrisp Apples', 'Crisp, sweet apples sold by the pound.', '2.49', 'FreshFarms', 80, true),
  stub(3, 'Strawberries', 'One pound clamshell of fresh strawberries.', '3.99', 'BerryGood', 0),
  stub(4, 'Baby Carrots', 'Peeled and washed baby carrots, 1 lb bag.', '1.29', 'GreenValley', 60),
  stub(5, 'Broccoli Crowns', 'Fresh broccoli crowns sold by the pound.', '1.99', 'GreenValley', 45),
  stub(6, 'Whole Milk', 'One gallon of vitamin D whole milk.', '3.49', 'DairyPure', 30, true),
  stub(7, 'Oat Milk', 'Half gallon of original oat milk, dairy free.', '4.29', 'Oatly', 25),
  stub(8, 'Sharp Cheddar Cheese', 'Aged sharp cheddar, 8 oz block.', '4.99', 'Tillamook', 40),
  stub(9, 'Fresh Mozzarella', 'Soft fresh mozzarella ball, 8 oz.', '5.49', 'BelGioioso', 0),
  stub(10, 'Sourdough Bread', 'Crusty artisan sourdough loaf, baked daily.', '5.99', 'CityBakery', 20, true),
  stub(11, 'Banana Nut Muffins', 'Four pack of banana nut muffins.', '6.49', 'CityBakery', 12),
];

/**
 * Stands in for `searchProducts` until the gateway routes /api/products.
 * Same response shape, sorted by name like the real service, but matching is
 * a plain case-insensitive substring search, not the real fuzzy one.
 */
export async function stubSearchProducts({ query, page = 1, pageSize = 20 }: ProductSearch): Promise<PaginatedProducts> {
  const term = query?.trim().toLowerCase();
  const matches = STUB_PRODUCTS
    .filter((p) => !term || p.name.toLowerCase().includes(term) || p.description.toLowerCase().includes(term))
    .sort((a, b) => a.name.localeCompare(b.name));
  const start = (page - 1) * pageSize;

  return {
    items: matches.slice(start, start + pageSize).map(({ description: _, ...summary }) => summary),
    page,
    pageSize,
    totalItems: matches.length,
    totalPages: Math.ceil(matches.length / pageSize),
  };
}

function stub(
  n: number,
  name: string,
  description: string,
  price: string,
  brand: string,
  inventory: number,
  hasImage = false,
): ProductSummary & { description: string } {
  const num = String(n).padStart(4, '0');
  return {
    id: `00000000-0000-4000-b000-${String(n).padStart(12, '0')}`,
    sku: `PRD-${num}`,
    name,
    description,
    price,
    brand,
    primaryImageUrl: hasImage ? `/images/products/prd-${num}-1.jpg` : null,
    availability: inventory > 0 ? 'IN_STOCK' : 'OUT_OF_STOCK',
  };
}
