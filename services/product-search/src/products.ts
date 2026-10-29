// Public product routes: search, browse, filter, and sort (GET /products, ICD
// PCAT-EXT-01), featured products (GET /products/featured, PCAT-EXT-05), and
// product detail (GET /products/{productId}, PCAT-EXT-02). Implements SRS v1.2
// FR-2.1, FR-2.2, FR-2.4 to FR-2.10, and the category filter half of FR-2.3
// (categories.ts has the navigation half); docs/srs.md.

import { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

import { invalid, isUuid, optionalInteger, optionalString } from './params.ts';

/** A product as listed in search results (Product Search ICD Table 5-1). */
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

/** GET /products' response body (Product Search ICD Table 5-5). */
export interface PaginatedProducts {
  items: ProductSummary[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

/** A product image as returned in the detail view (ICD Tables 5-2, 5-4). */
export interface ProductImage {
  id: string;
  url: string;
  sortOrder: number;
}

/** GET /products/{productId}'s response body (Product Search ICD Table 5-2). */
export interface ProductDetail {
  id: string;
  sku: string;
  name: string;
  description: string;
  /** Decimal string with two places, e.g. "4.99". */
  price: string;
  brand: string;
  category: { id: string; name: string };
  images: ProductImage[];
  inventoryCount: number;
  availability: 'IN_STOCK' | 'OUT_OF_STOCK';
}

/** PCAT-EXT-01's sort values (FR-2.10). */
export const SORT_ORDERS = ['relevance', 'price_asc', 'price_desc', 'name_asc', 'name_desc'] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

/** GET /products' query parameters, validated. Absent filters are undefined. */
export interface ProductSearch {
  query?: string;
  category?: string;
  priceMin?: string;
  priceMax?: string;
  brand?: string;
  /** Always resolved: the request's sort, or the default for it. */
  sort: SortOrder;
  page: number;
  pageSize: number;
}

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
export const DEFAULT_FEATURED_LIMIT = 10;
export const MAX_FEATURED_LIMIT = 50;

// PCAT-EXT-01 priceMin / priceMax: a non-negative decimal with up to two
// fractional digits, e.g. "4", "4.5", "4.99".
const PRICE = /^\d+(\.\d{1,2})?$/;

/**
 * Validates GET /products' query string (ICD PCAT-EXT-01). Throws a 400
 * VALIDATION_ERROR naming the offending parameter.
 * FR-2.4: category, price-range, and brand filters.
 * FR-2.7, FR-2.8: requested page, and page size up to MAX_PAGE_SIZE.
 * FR-2.10: sort is one of SORT_ORDERS; default relevance with a query, else
 * name_asc; relevance without a query is rejected.
 */
export function parseProductSearch(raw: Request['query']): ProductSearch {
  const query = optionalString(raw, 'query');
  const category = optionalString(raw, 'category');
  const priceMin = optionalString(raw, 'priceMin');
  const priceMax = optionalString(raw, 'priceMax');
  const brand = optionalString(raw, 'brand');
  const rawSort = optionalString(raw, 'sort');
  const page = optionalInteger(raw, 'page') ?? 1;
  const pageSize = optionalInteger(raw, 'pageSize') ?? DEFAULT_PAGE_SIZE;

  if (category !== undefined && !isUuid(category)) {
    throw invalid('category', 'category must be a well-formed UUID');
  }
  for (const [name, value] of [['priceMin', priceMin], ['priceMax', priceMax]] as const) {
    if (value !== undefined && !PRICE.test(value)) {
      throw invalid(name, `${name} must be a non-negative decimal with up to two fractional digits, e.g. "4.99"`);
    }
  }
  if (priceMin !== undefined && priceMax !== undefined && Number(priceMin) > Number(priceMax)) {
    throw invalid('priceMin', 'priceMin must not exceed priceMax');
  }
  if (rawSort !== undefined && !(SORT_ORDERS as readonly string[]).includes(rawSort)) {
    throw invalid('sort', `sort must be one of ${SORT_ORDERS.join(', ')}`);
  }
  const sort = (rawSort as SortOrder | undefined) ?? (query !== undefined ? 'relevance' : 'name_asc');
  if (sort === 'relevance' && query === undefined) {
    throw invalid('sort', 'sort=relevance requires a query');
  }
  if (page < 1) throw invalid('page', 'page must be 1 or greater');
  if (pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw invalid('pageSize', `pageSize must be between 1 and ${MAX_PAGE_SIZE}`);
  }

  return { query, category, priceMin, priceMax, brand, sort, page, pageSize };
}

/**
 * The SQL for a search: the shared WHERE clause (filters combine with AND) and
 * ORDER BY. `values` holds the WHERE clause's parameters, in order.
 * FR-2.10: orders by the requested sort; ties within every order, relevance
 * included, are broken by product id so pages are stable (PS ICD PCAT-EXT-01).
 */
export function buildSearchSql(search: ProductSearch): { where: string; orderBy: string; values: unknown[] } {
  const conditions: string[] = [];
  const values: unknown[] = [];
  const param = (value: unknown): string => {
    values.push(value);
    return `$${values.length}`;
  };
  let relevance: string | undefined;

  if (search.query !== undefined) {
    // Fuzzy: `<%` matches when the term is close to some word in the text
    // (pg_trgm word similarity; the threshold is set in initdb.sql).
    // FR-2.1: text search across product names and descriptions.
    // FR-2.2: fuzzy matching tolerates misspellings and partial terms.
    const q = param(search.query);
    conditions.push(`(${q} <% p.name OR ${q} <% p.description)`);
    relevance = `greatest(word_similarity(${q}, p.name), word_similarity(${q}, p.description)) DESC`;
  }
  if (search.category !== undefined) {
    // The category and everything below it, collected into an array first so
    // that category_id = ANY(...) can use the (category_id, price, brand)
    // index (PS ICD §4.2.1).
    // FR-2.3, FR-2.4: filter by hierarchical category, descendants included.
    conditions.push(`p.category_id = ANY(ARRAY(
      WITH RECURSIVE tree AS (
        SELECT id FROM categories WHERE id = ${param(search.category)}
        UNION ALL
        SELECT c.id FROM categories c JOIN tree ON c.parent_category_id = tree.id
      )
      SELECT id FROM tree
    ))`);
  }
  // FR-2.4: price-range and brand filters, combined with the others.
  if (search.priceMin !== undefined) conditions.push(`p.price >= ${param(search.priceMin)}`);
  if (search.priceMax !== undefined) conditions.push(`p.price <= ${param(search.priceMax)}`);
  if (search.brand !== undefined) conditions.push(`lower(p.brand) = lower(${param(search.brand)})`);

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { where, orderBy: `${orderKey(search.sort, relevance)}, p.id`, values };
}

/**
 * The leading ORDER BY key for a sort (FR-2.10); the caller appends p.id.
 * `relevance` is the query's score expression; parseProductSearch guarantees
 * it exists whenever sort is relevance.
 */
function orderKey(sort: SortOrder, relevance: string | undefined): string {
  switch (sort) {
    case 'relevance':
      if (relevance === undefined) throw new Error('relevance sort without a query');
      return relevance;
    case 'price_asc':
      return 'p.price';
    case 'price_desc':
      return 'p.price DESC';
    case 'name_asc':
      return 'p.name';
    case 'name_desc':
      return 'p.name DESC';
  }
}

/**
 * The Table 5-1 summary columns of products `p`. primaryImageUrl is the URL of
 * the product's image with the lowest sort_order (ties by image id), or null
 * when it has none (Tables 5-1, 5-4).
 */
const SUMMARY_COLUMNS = `p.id, p.sku, p.name, p.price::text AS price, p.brand,
         (SELECT i.url FROM product_images i
           WHERE i.product_id = p.id
           ORDER BY i.sort_order, i.id
           LIMIT 1) AS "primaryImageUrl",
         CASE WHEN p.inventory_count > 0 THEN 'IN_STOCK' ELSE 'OUT_OF_STOCK' END AS availability`;

/**
 * The page and count queries for a validated search, as searchProducts runs
 * them (exported so tests can EXPLAIN the exact SQL).
 */
export function buildSearchQueries(search: ProductSearch): {
  count: { text: string; values: unknown[] };
  page: { text: string; values: unknown[] };
} {
  const { where, orderBy, values } = buildSearchSql(search);
  const n = values.length;
  const offset = (search.page - 1) * search.pageSize;
  return {
    count: { text: `SELECT count(*)::int AS total FROM products p ${where}`, values },
    page: {
      text: `SELECT ${SUMMARY_COLUMNS}
       FROM products p
       ${where}
       ORDER BY ${orderBy}
       LIMIT $${n + 1} OFFSET $${n + 2}`,
      values: [...values, search.pageSize, offset],
    },
  };
}

/**
 * Runs a validated search and shapes the response (PS ICD Table 5-5).
 * totalPages is ceil(totalItems / pageSize), so 0 when nothing matches; a page
 * beyond totalPages is not an error and returns an empty items array.
 * FR-2.6, FR-2.7: one page of results, with totals for requesting more.
 */
export async function searchProducts(db: Db, search: ProductSearch): Promise<PaginatedProducts> {
  const queries = buildSearchQueries(search);
  const [count, page] = await Promise.all([
    db.query(queries.count.text, queries.count.values),
    db.query(queries.page.text, queries.page.values),
  ]);

  const totalItems = (count.rows[0] as { total: number } | undefined)?.total ?? 0;
  return {
    items: page.rows as ProductSummary[],
    page: search.page,
    pageSize: search.pageSize,
    totalItems,
    totalPages: Math.ceil(totalItems / search.pageSize),
  };
}

/**
 * Validates GET /products/featured's limit (ICD PCAT-EXT-05): default 10,
 * 1 to 50, else 400 VALIDATION_ERROR.
 */
export function parseFeaturedLimit(raw: Request['query']): number {
  const limit = optionalInteger(raw, 'limit') ?? DEFAULT_FEATURED_LIMIT;
  if (limit < 1) throw invalid('limit', 'limit must be 1 or greater');
  if (limit > MAX_FEATURED_LIMIT) throw invalid('limit', `limit must not exceed ${MAX_FEATURED_LIMIT}`);
  return limit;
}

/**
 * Up to `limit` featured products (products.is_featured, the curation flag),
 * as Table 5-1 summaries, ordered by name, then product id (PCAT-EXT-05), so
 * the result is stable.
 * FR-2.9: curated featured products, independent of search and filters.
 */
export async function featuredProducts(db: Db, limit: number): Promise<{ items: ProductSummary[] }> {
  const { rows } = await db.query(
    `SELECT ${SUMMARY_COLUMNS}
       FROM products p
       WHERE p.is_featured
       ORDER BY p.name, p.id
       LIMIT $1`,
    [limit],
  );
  return { items: rows as ProductSummary[] };
}

/**
 * One product's Table 5-2 detail, or undefined when no product has this id.
 * Images are ordered by sort_order (ties by image id); a product may have none.
 * FR-2.5: name, description, price, brand, images, and availability.
 */
export async function productDetail(db: Db, productId: string): Promise<ProductDetail | undefined> {
  const [product, images] = await Promise.all([
    db.query(
      `SELECT p.id, p.sku, p.name, p.description, p.price::text AS price, p.brand,
         c.id AS "categoryId", c.name AS "categoryName",
         p.inventory_count AS "inventoryCount",
         CASE WHEN p.inventory_count > 0 THEN 'IN_STOCK' ELSE 'OUT_OF_STOCK' END AS availability
       FROM products p
       JOIN categories c ON c.id = p.category_id
       WHERE p.id = $1`,
      [productId],
    ),
    db.query(
      `SELECT id, url, sort_order AS "sortOrder"
       FROM product_images
       WHERE product_id = $1
       ORDER BY sort_order, id`,
      [productId],
    ),
  ]);
  const row = product.rows[0] as
    | (Omit<ProductDetail, 'category' | 'images'> & { categoryId: string; categoryName: string })
    | undefined;
  if (!row) return undefined;
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    description: row.description,
    price: row.price,
    brand: row.brand,
    category: { id: row.categoryId, name: row.categoryName },
    images: images.rows as ProductImage[],
    inventoryCount: row.inventoryCount,
    availability: row.availability,
  };
}

/**
 * The /products routes. Unauthenticated, so guests and registered users alike
 * can use them (FR-2.1); an Authorization header is ignored, neither verified
 * nor rejected (PS ICD §4.4).
 */
export function createProductsRouter(db: Db): Router {
  const router = Router();

  // Search, browse, filter, and sort (ICD PCAT-EXT-01).
  router.get('/products', async (req: Request, res: Response) => {
    res.json(await searchProducts(db, parseProductSearch(req.query)));
  });

  // Featured products (ICD PCAT-EXT-05). Registered before
  // /products/:productId so "featured" is never taken as a product id.
  // FR-2.9: featured products for promotional display.
  router.get('/products/featured', async (req: Request, res: Response) => {
    res.json(await featuredProducts(db, parseFeaturedLimit(req.query)));
  });

  // Product detail (ICD PCAT-EXT-02). A malformed id is treated as unknown:
  // 404 without querying the database (ICD §8.3).
  // FR-2.5: product detail view.
  router.get('/products/:productId', async (req: Request<{ productId: string }>, res: Response) => {
    const { productId } = req.params;
    const product = isUuid(productId) ? await productDetail(db, productId) : undefined;
    if (!product) throw new ApiError('RESOURCE_NOT_FOUND', 'Product not found');
    res.json(product);
  });

  return router;
}
