import type { Db } from '@ecommerce/shared';

import { queryRows } from './query.ts';

// Data access for auth.users (Auth Service ICD v1.2 §4.2, docs/icd/auth-service.md).
// FR-1.1, FR-1.3, FR-1.5, FR-1.6: create an account with its verification token.
// FR-1.7: look an account up by email. FR-1.15: read and update the profile.

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  display_name: string;
  email_verified: boolean;
  contact_phone: string | null;
  created_at: Date;
}

export const USER_COLUMNS = 'id, email, password_hash, display_name, email_verified, contact_phone, created_at';

/**
 * Creates the user and its email-verification token in one statement, so the
 * user never exists without a verification token. Returns nothing if the
 * email is already registered.
 */
export async function insertUserWithVerificationToken(
  db: Db,
  user: { email: string; passwordHash: string; displayName: string },
  token: { hash: string; ttlSeconds: number },
): Promise<(UserRow & { token_expires_at: Date }) | undefined> {
  const [row] = await queryRows<UserRow & { token_expires_at: Date }>(
    db,
    `WITH new_user AS (
       INSERT INTO auth.users (email, password_hash, display_name)
       VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING
       RETURNING ${USER_COLUMNS}
     ), new_token AS (
       INSERT INTO auth.email_verification_tokens (token, user_id, expires_at)
       SELECT $4, id, now() + make_interval(secs => $5) FROM new_user
       RETURNING expires_at
     )
     SELECT new_user.*, new_token.expires_at AS token_expires_at FROM new_user, new_token`,
    [user.email, user.passwordHash, user.displayName, token.hash, token.ttlSeconds],
  );
  return row;
}

export async function findUserByEmail(db: Db, email: string): Promise<UserRow | undefined> {
  const [user] = await queryRows<UserRow>(db, `SELECT ${USER_COLUMNS} FROM auth.users WHERE email = $1`, [email]);
  return user;
}

export async function findUserById(db: Db, id: string): Promise<UserRow | undefined> {
  const [user] = await queryRows<UserRow>(db, `SELECT ${USER_COLUMNS} FROM auth.users WHERE id = $1`, [id]);
  return user;
}

/**
 * Updates the display name (unless null) and the contact phone (only when
 * `setContactPhone`; null clears it). Returns nothing if the user is gone.
 */
export async function updateUserProfile(
  db: Db,
  id: string,
  change: { displayName: string | null; setContactPhone: boolean; contactPhone: string | null },
): Promise<UserRow | undefined> {
  const [user] = await queryRows<UserRow>(
    db,
    `UPDATE auth.users SET
       display_name = COALESCE($2, display_name),
       contact_phone = CASE WHEN $3::boolean THEN $4 ELSE contact_phone END
     WHERE id = $1
     RETURNING ${USER_COLUMNS}`,
    [id, change.displayName, change.setContactPhone, change.contactPhone],
  );
  return user;
}
