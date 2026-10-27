// Public product search, browse, and filter (GET /products, ICD PCAT-EXT-01).
// Implements SRS v1.2 FR-2.1, FR-2.2, FR-2.4, FR-2.6–FR-2.8, and partly
// FR-2.3 and FR-2.10; docs/srs.md. FR-2.5 (product detail view) and FR-2.9
// (featured products) have no route here.

import { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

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

/** GET /products' query parameters, validated. Absent filters are undefined. */
export interface ProductSearch {
  query?: string;
  category?: string;
  priceMin?: string;
  priceMax?: string;
  brand?: string;
  page: number;
  pageSize: number;
}

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRICE = /^\d+\.\d{2}$/;
const INTEGER = /^\d+$/;

/**
 * Validates GET /products' query string (ICD PCAT-EXT-01). Throws a 400
 * VALIDATION_ERROR naming the offending parameter.
 * FR-2.4: category, price-range, and brand filters.
 * FR-2.7, FR-2.8: requested page, and page size up to MAX_PAGE_SIZE.
 */
export function parseProductSearch(raw: Request['query']): ProductSearch {
  const query = optionalString(raw, 'query');
  const category = optionalString(raw, 'category');
  const priceMin = optionalString(raw, 'priceMin');
  const priceMax = optionalString(raw, 'priceMax');
  const brand = optionalString(raw, 'brand');
  const page = optionalInteger(raw, 'page') ?? 1;
  const pageSize = optionalInteger(raw, 'pageSize') ?? DEFAULT_PAGE_SIZE;

  if (category !== undefined && !UUID.test(category)) {
    throw invalid('category', 'category must be a UUID');
  }
  for (const [name, value] of [['priceMin', priceMin], ['priceMax', priceMax]] as const) {
    if (value !== undefined && !PRICE.test(value)) {
      throw invalid(name, `${name} must be a price with two decimal places, e.g. "4.99"`);
    }
  }
  if (priceMin !== undefined && priceMax !== undefined && Number(priceMin) > Number(priceMax)) {
    throw invalid('priceMin', 'priceMin must not be greater than priceMax');
  }
  if (page < 1) throw invalid('page', 'page must be at least 1');
  if (pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw invalid('pageSize', `pageSize must be between 1 and ${MAX_PAGE_SIZE}`);
  }

  return { query, category, priceMin, priceMax, brand, page, pageSize };
}

/**
 * The SQL for a search: the shared WHERE clause (filters combine with AND) and
 * ORDER BY. `values` holds the WHERE clause's parameters, in order.
 * FR-2.10: sorts by relevance for a text search, else by name (partial: no
 * client-selected sort, and no price sort).
 */
export function buildSearchSql(search: ProductSearch): { where: string; orderBy: string; values: unknown[] } {
  const conditions: string[] = [];
  const values: unknown[] = [];
  const param = (value: unknown): string => {
    values.push(value);
    return `$${values.length}`;
  };
  let orderBy = 'p.name, p.id';

  if (search.query !== undefined) {
    // Fuzzy: `<%` matches when the term is close to some word in the text
    // (pg_trgm word similarity; the threshold is set in initdb.sql). Best
    // matches first.
    // FR-2.1: text search across product names and descriptions.
    // FR-2.2: fuzzy matching tolerates misspellings and partial terms.
    const q = param(search.query);
    conditions.push(`(${q} <% p.name OR ${q} <% p.description)`);
    orderBy = `greatest(word_similarity(${q}, p.name), word_similarity(${q}, p.description)) DESC, ${orderBy}`;
  }
  if (search.category !== undefined) {
    // The category and everything below it.
    // FR-2.3, FR-2.4: browse/filter by hierarchical category (partial FR-2.3:
    // no route lists categories for parent/child navigation).
    conditions.push(`p.category_id IN (
      WITH RECURSIVE tree AS (
        SELECT id FROM categories WHERE id = ${param(search.category)}
        UNION ALL
        SELECT c.id FROM categories c JOIN tree ON c.parent_category_id = tree.id
      )
      SELECT id FROM tree
    )`);
  }
  // FR-2.4: price-range and brand filters, combined with the others.
  if (search.priceMin !== undefined) conditions.push(`p.price >= ${param(search.priceMin)}`);
  if (search.priceMax !== undefined) conditions.push(`p.price <= ${param(search.priceMax)}`);
  if (search.brand !== undefined) conditions.push(`lower(p.brand) = lower(${param(search.brand)})`);

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return { where, orderBy, values };
}

/**
 * Runs a validated search and shapes the response.
 * FR-2.6, FR-2.7: one page of results, with totals for requesting more.
 */
export async function searchProducts(db: Db, search: ProductSearch): Promise<PaginatedProducts> {
  const { where, orderBy, values } = buildSearchSql(search);
  const n = values.length;
  const offset = (search.page - 1) * search.pageSize;

  const [count, page] = await Promise.all([
    db.query(`SELECT count(*)::int AS total FROM products p ${where}`, values),
    db.query(
      `SELECT p.id, p.sku, p.name, p.price::text AS price, p.brand,
         (SELECT i.url FROM product_images i
           WHERE i.product_id = p.id
           ORDER BY i.sort_order, i.id
           LIMIT 1) AS "primaryImageUrl",
         CASE WHEN p.inventory_count > 0 THEN 'IN_STOCK' ELSE 'OUT_OF_STOCK' END AS availability
       FROM products p
       ${where}
       ORDER BY ${orderBy}
       LIMIT $${n + 1} OFFSET $${n + 2}`,
      [...values, search.pageSize, offset],
    ),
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

/** The /products routes. */
export function createProductsRouter(db: Db): Router {
  const router = Router();

  // Search, browse, and filter (ICD PCAT-EXT-01). Unauthenticated, so guests
  // and registered users alike can search (FR-2.1).
  router.get('/products', async (req: Request, res: Response) => {
    res.json(await searchProducts(db, parseProductSearch(req.query)));
  });

  return router;
}

function invalid(parameter: string, message: string): ApiError {
  return new ApiError(400, 'VALIDATION_ERROR', message, { parameter });
}

/** A single-valued string parameter; empty counts as absent. */
function optionalString(raw: Request['query'], name: string): string | undefined {
  const value = raw[name];
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string') throw invalid(name, `${name} must be given at most once`);
  return value;
}

function optionalInteger(raw: Request['query'], name: string): number | undefined {
  const value = optionalString(raw, name);
  if (value === undefined) return undefined;
  if (!INTEGER.test(value)) throw invalid(name, `${name} must be an integer`);
  return Number(value);
}
