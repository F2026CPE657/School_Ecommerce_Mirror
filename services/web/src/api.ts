/**
 * The page's calls to the backend. Everything goes through the API gateway
 * under /api on the page's own origin, never straight to a service.
 *
 * `searchProducts` and `listCategories` are the real calls (PCAT-EXT-01,
 * PCAT-EXT-03); `stubSearchProducts` and `stubListCategories` serve the
 * sample catalog in memory, for tests and for working without the backend.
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

/** How results can be ordered (FR-2.10). `relevance` needs a query. */
export type ProductSort = 'relevance' | 'price_asc' | 'price_desc' | 'name_asc' | 'name_desc';

/**
 * What the search page can ask for (ICD PCAT-EXT-01). The filters combine
 * with AND (FR-2.4); a category includes its subcategories.
 */
export interface ProductSearch {
  query?: string;
  /** A category id. */
  category?: string;
  /** Inclusive bounds, decimal strings with up to two places, e.g. "4.99". */
  priceMin?: string;
  priceMax?: string;
  /** Exact brand, case-insensitive. */
  brand?: string;
  sort?: ProductSort;
  page?: number;
  pageSize?: number;
}

/** A category at one level of the tree (OpenAPI CategorySummary). */
export interface Category {
  id: string;
  name: string;
  parentCategoryId: string | null;
  hasSubcategories: boolean;
}

/** A top-level category with its subcategories, for the filter list. */
export interface CategoryNode extends Category {
  children: CategoryNode[];
}

/** Lists the categories under `parentId` (top level when omitted). */
export type ListCategories = (parentId?: string) => Promise<Category[]>;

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
  if (search.category) params.set('category', search.category);
  if (search.priceMin) params.set('priceMin', search.priceMin);
  if (search.priceMax) params.set('priceMax', search.priceMax);
  if (search.brand) params.set('brand', search.brand);
  if (search.sort) params.set('sort', search.sort);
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

/** One product in full (OpenAPI ProductDetail, ICD PCAT-EXT-02). */
export interface ProductDetail {
  id: string;
  sku: string;
  name: string;
  description: string;
  /** Decimal string with two places, e.g. "4.99". */
  price: string;
  brand: string;
  category: { id: string; name: string };
  /** Zero or more, in display order. */
  images: { id: string; url: string; sortOrder: number }[];
  inventoryCount: number;
  availability: 'IN_STOCK' | 'OUT_OF_STOCK';
}

/** Fetches one product's details. */
export type GetProduct = (productId: string) => Promise<ProductDetail>;

/** GET /api/products/{productId} (ICD PCAT-EXT-02, FR-2.5). */
export async function getProduct(productId: string, fetchFn: typeof fetch = fetch): Promise<ProductDetail> {
  const res = await fetchFn(`/api/products/${encodeURIComponent(productId)}`);
  if (!res.ok) {
    const body = (await res.json().catch(() => undefined)) as { error?: { code?: string; message?: string } } | undefined;
    throw new ApiRequestError(
      res.status,
      body?.error?.code,
      res.status === 404 ? 'This product is no longer available.' : (body?.error?.message ?? `Couldn't load the product (HTTP ${res.status})`),
    );
  }
  return (await res.json()) as ProductDetail;
}

/** GET /api/categories (ICD PCAT-EXT-03): one level of the category tree. */
export async function listCategories(parentId?: string, fetchFn: typeof fetch = fetch): Promise<Category[]> {
  const res = await fetchFn(parentId ? `/api/categories?parentId=${encodeURIComponent(parentId)}` : '/api/categories');
  if (!res.ok) {
    const body = (await res.json().catch(() => undefined)) as { error?: { code?: string; message?: string } } | undefined;
    throw new ApiRequestError(res.status, body?.error?.code, body?.error?.message ?? `Categories failed (HTTP ${res.status})`);
  }
  return ((await res.json()) as { categories: Category[] }).categories;
}

/**
 * The whole category tree, a level at a time (the API has no "whole tree"
 * call). The catalog has a handful of categories, so this is a few requests.
 */
export async function loadCategoryTree(list: ListCategories, parentId?: string): Promise<CategoryNode[]> {
  const level = await list(parentId);
  return Promise.all(
    level.map(async (c) => ({ ...c, children: c.hasSubcategories ? await loadCategoryTree(list, c.id) : [] })),
  );
}

// --- The sample catalog, in memory ---------------------------------------------

const CATEGORY = {
  produce: '00000000-0000-4000-a000-000000000001',
  fruits: '00000000-0000-4000-a000-000000000002',
  vegetables: '00000000-0000-4000-a000-000000000003',
  dairy: '00000000-0000-4000-a000-000000000004',
  milk: '00000000-0000-4000-a000-000000000005',
  cheese: '00000000-0000-4000-a000-000000000006',
  bakery: '00000000-0000-4000-a000-000000000007',
};

/** The sample categories (Product Search migration 002_sample_catalog). */
export const STUB_CATEGORIES: readonly Category[] = [
  { id: CATEGORY.bakery, name: 'Bakery', parentCategoryId: null, hasSubcategories: false },
  { id: CATEGORY.dairy, name: 'Dairy', parentCategoryId: null, hasSubcategories: true },
  { id: CATEGORY.cheese, name: 'Cheese', parentCategoryId: CATEGORY.dairy, hasSubcategories: false },
  { id: CATEGORY.milk, name: 'Milk', parentCategoryId: CATEGORY.dairy, hasSubcategories: false },
  { id: CATEGORY.produce, name: 'Produce', parentCategoryId: null, hasSubcategories: true },
  { id: CATEGORY.fruits, name: 'Fruits', parentCategoryId: CATEGORY.produce, hasSubcategories: false },
  { id: CATEGORY.vegetables, name: 'Vegetables', parentCategoryId: CATEGORY.produce, hasSubcategories: false },
];

/** Stands in for `listCategories`: ordered by name, like the real service. */
export async function stubListCategories(parentId?: string): Promise<Category[]> {
  return STUB_CATEGORIES.filter((c) => c.parentCategoryId === (parentId ?? null)).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
}

/** A stub product: the summary plus what only the stub's filtering and details need. */
export type StubProduct = ProductSummary & { description: string; categoryId: string; inventoryCount: number };

/**
 * The sample catalog from Product Search's 002_sample_catalog migration, so
 * the stub shows the same products (and photos) the real service will.
 */
export const STUB_PRODUCTS: readonly StubProduct[] = [
  stub(1, 'Organic Bananas', 'A bunch of ripe organic bananas, about 2 lbs.', '0.69', 'FreshFarms', CATEGORY.fruits, 150, 'banana.jpeg'),
  stub(2, 'Honeycrisp Apples', 'Crisp, sweet apples sold by the pound.', '2.49', 'FreshFarms', CATEGORY.fruits, 80, 'honeycrispapple.jpeg'),
  stub(3, 'Strawberries', 'One pound clamshell of fresh strawberries.', '3.99', 'BerryGood', CATEGORY.fruits, 0, 'strawberry.jpeg'),
  stub(4, 'Baby Carrots', 'Peeled and washed baby carrots, 1 lb bag.', '1.29', 'GreenValley', CATEGORY.vegetables, 60, 'babycarrot.jpeg'),
  stub(5, 'Broccoli Crowns', 'Fresh broccoli crowns sold by the pound.', '1.99', 'GreenValley', CATEGORY.vegetables, 45, 'broccolicrown.jpeg'),
  stub(6, 'Whole Milk', 'One gallon of vitamin D whole milk.', '3.49', 'DairyPure', CATEGORY.milk, 30, 'wholemilk.jpeg'),
  stub(7, 'Oat Milk', 'Half gallon of original oat milk, dairy free.', '4.29', 'Oatly', CATEGORY.milk, 25, 'oatmilk.jpeg'),
  stub(8, 'Sharp Cheddar Cheese', 'Aged sharp cheddar, 8 oz block.', '4.99', 'Tillamook', CATEGORY.cheese, 40),
  stub(9, 'Fresh Mozzarella', 'Soft fresh mozzarella ball, 8 oz.', '5.49', 'BelGioioso', CATEGORY.cheese, 0, 'mozarella.jpeg'),
  stub(10, 'Sourdough Bread', 'Crusty artisan sourdough loaf, baked daily.', '5.99', 'CityBakery', CATEGORY.bakery, 20, 'sourdoughbread.jpeg'),
  stub(11, 'Banana Nut Muffins', 'Four pack of banana nut muffins.', '6.49', 'CityBakery', CATEGORY.bakery, 12),
];

/** A category and all the categories under it. */
function withDescendants(id: string): Set<string> {
  const ids = new Set([id]);
  for (const c of STUB_CATEGORIES) if (c.parentCategoryId && ids.has(c.parentCategoryId)) ids.add(c.id);
  return ids;
}

/**
 * Stands in for `searchProducts`. Same response shape and filters as the real
 * service (category with its subcategories, price bounds, exact brand, sort),
 * but matching is a plain case-insensitive substring search, not the real
 * fuzzy one, and "relevance" orders by name.
 */
export async function stubSearchProducts({
  query,
  category,
  priceMin,
  priceMax,
  brand,
  sort,
  page = 1,
  pageSize = 20,
}: ProductSearch): Promise<PaginatedProducts> {
  const term = query?.trim().toLowerCase();
  const categories = category ? withDescendants(category) : undefined;
  const min = priceMin ? Number(priceMin) : -Infinity;
  const max = priceMax ? Number(priceMax) : Infinity;
  if (min > max) throw new ApiRequestError(400, 'VALIDATION_ERROR', 'priceMin must not exceed priceMax');

  const order: Record<ProductSort, (a: StubProduct, b: StubProduct) => number> = {
    relevance: (a, b) => a.name.localeCompare(b.name),
    name_asc: (a, b) => a.name.localeCompare(b.name),
    name_desc: (a, b) => b.name.localeCompare(a.name),
    price_asc: (a, b) => Number(a.price) - Number(b.price) || a.id.localeCompare(b.id),
    price_desc: (a, b) => Number(b.price) - Number(a.price) || a.id.localeCompare(b.id),
  };
  const matches = STUB_PRODUCTS.filter(
    (p) =>
      (!term || p.name.toLowerCase().includes(term) || p.description.toLowerCase().includes(term)) &&
      (!categories || categories.has(p.categoryId)) &&
      Number(p.price) >= min &&
      Number(p.price) <= max &&
      (!brand || p.brand.toLowerCase() === brand.toLowerCase()),
  ).sort(order[sort ?? 'name_asc']);
  const start = (page - 1) * pageSize;

  return {
    items: matches
      .slice(start, start + pageSize)
      .map(({ description: _d, categoryId: _c, inventoryCount: _i, ...summary }) => summary),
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
  categoryId: string,
  inventory: number,
  /** The photo's file in public/images/products/, if it has one. */
  photo?: string,
): StubProduct {
  const num = String(n).padStart(4, '0');
  return {
    id: `00000000-0000-4000-b000-${String(n).padStart(12, '0')}`,
    sku: `PRD-${num}`,
    name,
    description,
    price,
    brand,
    categoryId,
    inventoryCount: inventory,
    primaryImageUrl: photo ? `/images/products/${photo}` : null,
    availability: inventory > 0 ? 'IN_STOCK' : 'OUT_OF_STOCK',
  };
}

/** Stands in for `getProduct`: the sample catalog's product in full. */
export async function stubGetProduct(productId: string): Promise<ProductDetail> {
  const p = STUB_PRODUCTS.find((x) => x.id === productId);
  if (!p) throw new ApiRequestError(404, 'PRODUCT_NOT_FOUND', 'This product is no longer available.');
  const category = STUB_CATEGORIES.find((c) => c.id === p.categoryId)!;
  return {
    id: p.id,
    sku: p.sku,
    name: p.name,
    description: p.description,
    price: p.price,
    brand: p.brand,
    category: { id: category.id, name: category.name },
    images: p.primaryImageUrl ? [{ id: `${p.id}-image`, url: p.primaryImageUrl, sortOrder: 0 }] : [],
    inventoryCount: p.inventoryCount,
    availability: p.availability,
  };
}
