// Public category navigation: GET /categories (ICD PCAT-EXT-03) and
// GET /categories/{categoryId} (PCAT-EXT-04). Implements SRS v1.2 FR-2.3
// (browse by hierarchical category, navigating between parent and child
// categories); docs/srs.md. Products in a category and its descendants come
// from GET /products?category= (products.ts).

import { Router } from 'express';
import type { Request, Response } from 'express';

import { ApiError } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

import { invalid, isUuid, optionalString } from './params.ts';

/** One entry of GET /categories (Table 5-3, plus hasSubcategories). */
export interface CategorySummary {
  id: string;
  name: string;
  parentCategoryId: string | null;
  hasSubcategories: boolean;
}

/** GET /categories/{categoryId}'s response body. */
export interface CategoryDetail {
  id: string;
  name: string;
  parentCategoryId: string | null;
  subcategories: { id: string; name: string }[];
}

/**
 * The categories directly under `parentId`, or the root categories when it
 * is undefined, ordered by name, then id (PCAT-EXT-03).
 * FR-2.3: one level of the category hierarchy.
 */
export async function listCategories(db: Db, parentId: string | undefined): Promise<CategorySummary[]> {
  const { rows } = await db.query(
    `SELECT c.id, c.name, c.parent_category_id AS "parentCategoryId",
       EXISTS (SELECT 1 FROM categories s WHERE s.parent_category_id = c.id) AS "hasSubcategories"
     FROM categories c
     WHERE ${parentId === undefined ? 'c.parent_category_id IS NULL' : 'c.parent_category_id = $1'}
     ORDER BY c.name, c.id`,
    parentId === undefined ? [] : [parentId],
  );
  return rows as CategorySummary[];
}

/**
 * One category with its immediate subcategories (name, then id), or undefined
 * when no category has this id.
 * FR-2.3: navigation from a parent category to its children.
 */
export async function categoryDetail(db: Db, categoryId: string): Promise<CategoryDetail | undefined> {
  const [category, children] = await Promise.all([
    db.query(`SELECT id, name, parent_category_id AS "parentCategoryId" FROM categories WHERE id = $1`, [categoryId]),
    db.query(`SELECT id, name FROM categories WHERE parent_category_id = $1 ORDER BY name, id`, [categoryId]),
  ]);
  const row = category.rows[0] as Omit<CategoryDetail, 'subcategories'> | undefined;
  if (!row) return undefined;
  return { ...row, subcategories: children.rows as CategoryDetail['subcategories'] };
}

/**
 * The /categories routes. Unauthenticated (FR-2.1); an Authorization header
 * is ignored (PS ICD §4.4).
 */
export function createCategoriesRouter(db: Db): Router {
  const router = Router();

  // List one level of the hierarchy (ICD PCAT-EXT-03): the roots, or the
  // direct children of parentId. A malformed parentId is 400; a well-formed
  // one matching no category is 404.
  // FR-2.3: parent/child category navigation.
  router.get('/categories', async (req: Request, res: Response) => {
    const parentId = optionalString(req.query, 'parentId');
    if (parentId !== undefined) {
      if (!isUuid(parentId)) throw invalid('parentId', 'parentId must be a well-formed UUID');
      const { rows } = await db.query(`SELECT 1 FROM categories WHERE id = $1`, [parentId]);
      if (rows.length === 0) throw categoryNotFound();
    }
    res.json({ categories: await listCategories(db, parentId) });
  });

  // One category and its subcategories (ICD PCAT-EXT-04). A malformed id is
  // treated as unknown: 404 without querying the database (ICD §8.3).
  // FR-2.3: navigation to child categories.
  router.get('/categories/:categoryId', async (req: Request<{ categoryId: string }>, res: Response) => {
    const { categoryId } = req.params;
    const category = isUuid(categoryId) ? await categoryDetail(db, categoryId) : undefined;
    if (!category) throw categoryNotFound();
    res.json(category);
  });

  return router;
}

function categoryNotFound(): ApiError {
  return new ApiError('RESOURCE_NOT_FOUND', 'Category not found');
}
