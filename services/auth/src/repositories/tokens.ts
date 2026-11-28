import type { Db } from '@ecommerce/shared';

import { queryRows } from './query.ts';
import { USER_COLUMNS } from './users.ts';
import type { UserRow } from './users.ts';

// Data access for the token tables: auth.refresh_tokens,
// auth.email_verification_tokens, auth.password_reset_tokens (Auth Service
// ICD v1.2 §4.2, docs/icd/auth-service.md). One-time tokens are stored as
// their SHA-256 hash.
// FR-1.6: consume the email-verification token. FR-1.9, FR-1.22: record,
// look up, and revoke refresh tokens. FR-1.17, FR-1.18: password-reset tokens.

// --- Refresh tokens ----------------------------------------------------------

/** Records an issued refresh token's jti so it can be revoked. */
export async function insertRefreshToken(
  db: Db,
  token: { jti: string; userId: string; iat: number; exp: number },
): Promise<void> {
  await db.query(
    `INSERT INTO auth.refresh_tokens (jti, user_id, issued_at, expires_at)
     VALUES ($1, $2, to_timestamp($3), to_timestamp($4))`,
    [token.jti, token.userId, token.iat, token.exp],
  );
}

/** The user of a refresh token that is unrevoked and unexpired, if any. */
export async function findUserByActiveRefreshToken(db: Db, jti: string, userId: string): Promise<UserRow | undefined> {
  const [user] = await queryRows<UserRow>(
    db,
    `SELECT ${USER_COLUMNS.split(', ').map((c) => `u.${c}`).join(', ')}
     FROM auth.refresh_tokens r JOIN auth.users u ON u.id = r.user_id
     WHERE r.jti = $1 AND r.user_id = $2 AND r.revoked_at IS NULL AND r.expires_at > now()`,
    [jti, userId],
  );
  return user;
}

/** Revokes the user's refresh token; false if it was unknown or already revoked. */
export async function revokeRefreshToken(db: Db, jti: string, userId: string): Promise<boolean> {
  const revoked = await queryRows(
    db,
    `UPDATE auth.refresh_tokens SET revoked_at = now()
     WHERE jti = $1 AND user_id = $2 AND revoked_at IS NULL
     RETURNING jti`,
    [jti, userId],
  );
  return revoked.length > 0;
}

// --- Email verification tokens ---------------------------------------------

/**
 * Consumes the token and verifies the user in one statement; the WHERE clause
 * makes a concurrent second use find nothing to consume. Returns the verified
 * user's id, or nothing if no usable token matched.
 */
export async function consumeVerificationToken(db: Db, hash: string): Promise<string | undefined> {
  const [verified] = await queryRows<{ id: string }>(
    db,
    `WITH consumed AS (
       UPDATE auth.email_verification_tokens SET used_at = now()
       WHERE token = $1 AND used_at IS NULL AND expires_at > now()
       RETURNING user_id
     )
     UPDATE auth.users SET email_verified = TRUE
     WHERE id IN (SELECT user_id FROM consumed)
     RETURNING id`,
    [hash],
  );
  return verified?.id;
}

/** Whether a verification token with this hash exists at all (used or not). */
export async function verificationTokenExists(db: Db, hash: string): Promise<boolean> {
  const [existing] = await queryRows(db, 'SELECT 1 FROM auth.email_verification_tokens WHERE token = $1', [hash]);
  return existing !== undefined;
}

/**
 * When the user's most recent verification token was issued, or nothing if
 * they have none. Tokens have no issued-at column, so this is the latest
 * expiry minus the lifetime it was issued with.
 */
export async function lastVerificationTokenIssuedAt(db: Db, userId: string, ttlSeconds: number): Promise<Date | undefined> {
  const [row] = await queryRows<{ issued_at: Date | null }>(
    db,
    `SELECT max(expires_at) - make_interval(secs => $2) AS issued_at
     FROM auth.email_verification_tokens WHERE user_id = $1`,
    [userId, ttlSeconds],
  );
  return row?.issued_at ?? undefined;
}

/**
 * Retires the user's unused verification tokens and stores a new one, in one
 * statement, so only the newest emailed code works. Returns when it expires.
 */
export async function replaceVerificationToken(db: Db, userId: string, hash: string, ttlSeconds: number): Promise<Date> {
  const [row] = await queryRows<{ expires_at: Date }>(
    db,
    `WITH retired AS (
       UPDATE auth.email_verification_tokens SET used_at = now()
       WHERE user_id = $2 AND used_at IS NULL
     )
     INSERT INTO auth.email_verification_tokens (token, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(secs => $3))
     RETURNING expires_at`,
    [hash, userId, ttlSeconds],
  );
  return row!.expires_at;
}

// --- Password-reset tokens -------------------------------------------------------

/** Stores a reset token for the user; returns when it expires. */
export async function insertPasswordResetToken(db: Db, hash: string, userId: string, ttlSeconds: number): Promise<Date> {
  const [row] = await queryRows<{ expires_at: Date }>(
    db,
    `INSERT INTO auth.password_reset_tokens (token, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(secs => $3))
     RETURNING expires_at`,
    [hash, userId, ttlSeconds],
  );
  return row!.expires_at;
}

/** A reset token, whether it is still usable, and its owner's email and name. */
export async function findPasswordResetToken(
  db: Db,
  hash: string,
): Promise<{ usable: boolean; email: string; display_name: string } | undefined> {
  const [found] = await queryRows<{ usable: boolean; email: string; display_name: string }>(
    db,
    `SELECT (t.used_at IS NULL AND t.expires_at > now()) AS usable, u.email, u.display_name
     FROM auth.password_reset_tokens t JOIN auth.users u ON u.id = t.user_id
     WHERE t.token = $1`,
    [hash],
  );
  return found;
}

/**
 * Consumes the reset token, sets the password, and revokes every refresh
 * token in one statement, so they happen together or not at all (Auth ICD
 * §4.2). False if the token was no longer usable.
 */
export async function resetPasswordWithToken(db: Db, hash: string, passwordHash: string): Promise<boolean> {
  const [reset] = await queryRows<{ id: string }>(
    db,
    `WITH consumed AS (
       UPDATE auth.password_reset_tokens SET used_at = now()
       WHERE token = $1 AND used_at IS NULL AND expires_at > now()
       RETURNING user_id
     ), updated AS (
       UPDATE auth.users SET password_hash = $2
       WHERE id IN (SELECT user_id FROM consumed)
       RETURNING id
     ), revoked AS (
       UPDATE auth.refresh_tokens SET revoked_at = now()
       WHERE user_id IN (SELECT user_id FROM consumed) AND revoked_at IS NULL
     )
     SELECT id FROM updated`,
    [hash, passwordHash],
  );
  return reset !== undefined;
}
