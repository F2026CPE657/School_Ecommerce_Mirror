import type { Db } from '@ecommerce/shared';

// Query helper shared by the Auth Service repositories. No SRS functional
// requirement (data-access plumbing, SDD v1.2 §2.1 / SRS v1.2 §3.6.4).

/** Runs a query and returns its rows typed as `T`. */
export async function queryRows<T>(db: Db, text: string, values?: unknown[]): Promise<T[]> {
  const { rows } = await db.query(text, values);
  return rows as T[];
}
