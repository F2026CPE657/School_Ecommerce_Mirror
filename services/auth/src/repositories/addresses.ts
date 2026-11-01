import type { Db } from '@ecommerce/shared';

import { queryRows } from './query.ts';

// Data access for auth.addresses (Auth Service ICD v1.2 §4.2, docs/icd/auth-service.md).
// Every query is scoped to the owning user (Auth ICD §7.2).
// FR-1.16: list, add, update, and delete saved shipping addresses.
// FR-4.4: look up the saved address selected at checkout.

export interface AddressRow {
  id: string;
  user_id: string;
  line1: string;
  line2: string | null;
  city: string;
  region: string;
  postal_code: string;
  country: string;
  is_default: boolean;
}

const ADDRESS_COLUMNS = 'id, user_id, line1, line2, city, region, postal_code, country, is_default';

/** The address if it exists and belongs to the user. `id` must be a UUID. */
export async function findOwnedAddress(db: Db, id: string, userId: string): Promise<AddressRow | undefined> {
  const [row] = await queryRows<AddressRow>(
    db,
    `SELECT ${ADDRESS_COLUMNS} FROM auth.addresses WHERE id = $1 AND user_id = $2`,
    [id, userId],
  );
  return row;
}

/** The user's addresses, default first, then oldest first. */
export async function listAddresses(db: Db, userId: string): Promise<AddressRow[]> {
  return queryRows<AddressRow>(
    db,
    `SELECT ${ADDRESS_COLUMNS} FROM auth.addresses WHERE user_id = $1 ORDER BY is_default DESC, created_at, id`,
    [userId],
  );
}

export interface NewAddress {
  line1: string;
  line2: string | null;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  isDefault: boolean;
}

/** Inserts an address; making it the default and un-defaulting the others happen together. */
export async function insertAddress(db: Db, userId: string, a: NewAddress): Promise<AddressRow> {
  const [row] = await queryRows<AddressRow>(
    db,
    `WITH cleared AS (
       UPDATE auth.addresses SET is_default = FALSE
       WHERE user_id = $1 AND is_default AND $8::boolean
     )
     INSERT INTO auth.addresses (user_id, line1, line2, city, region, postal_code, country, is_default)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING ${ADDRESS_COLUMNS}`,
    [userId, a.line1, a.line2, a.city, a.region, a.postalCode, a.country, a.isDefault],
  );
  return row!;
}

/** A partial update: null leaves a field as is, except line2, which `setLine2` controls. */
export interface AddressChange {
  line1: string | null;
  setLine2: boolean;
  line2: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  country: string | null;
  isDefault: boolean | null;
}

/**
 * Updates the user's address (un-defaulting the others if it becomes the
 * default). Returns nothing if it no longer exists.
 */
export async function updateAddress(db: Db, id: string, userId: string, c: AddressChange): Promise<AddressRow | undefined> {
  const [row] = await queryRows<AddressRow>(
    db,
    `WITH cleared AS (
       UPDATE auth.addresses SET is_default = FALSE
       WHERE user_id = $2 AND id <> $1 AND is_default AND $9::boolean IS TRUE
     )
     UPDATE auth.addresses SET
       line1 = COALESCE($3, line1),
       line2 = CASE WHEN $4::boolean THEN $5 ELSE line2 END,
       city = COALESCE($6, city),
       region = COALESCE($7, region),
       postal_code = COALESCE($8, postal_code),
       is_default = COALESCE($9, is_default),
       country = COALESCE($10, country)
     WHERE id = $1 AND user_id = $2
     RETURNING ${ADDRESS_COLUMNS}`,
    [id, userId, c.line1, c.setLine2, c.line2, c.city, c.region, c.postalCode, c.isDefault, c.country],
  );
  return row;
}

export async function deleteAddress(db: Db, id: string, userId: string): Promise<void> {
  await db.query('DELETE FROM auth.addresses WHERE id = $1 AND user_id = $2', [id, userId]);
}
