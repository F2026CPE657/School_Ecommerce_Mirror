import type { Db } from '@ecommerce/shared';

import { queryRows } from './query.ts';

// Data access for auth.auth_failure_counters (Auth Service ICD v1.2 §4.2,
// §7.4, docs/icd/auth-service.md): one row per key, `account:<normalized
// email>` or `ip:<source ip>`; source_ip is the last IP seen.
// FR-1.14: lock after repeated failures, per account and per source IP.

/** Whether any of the keys is currently locked. */
export async function isLocked(db: Db, keys: string[]): Promise<boolean> {
  const locked = await queryRows(
    db,
    'SELECT 1 FROM auth.auth_failure_counters WHERE account_key = ANY($1::text[]) AND locked_until > now()',
    [keys],
  );
  return locked.length > 0;
}

/**
 * Increments every key's counter and applies the lock in one atomic
 * statement. A lock that has run out starts the count over.
 */
export async function recordFailure(
  db: Db,
  keys: string[],
  sourceIp: string,
  { maxFailures, lockoutSeconds }: { maxFailures: number; lockoutSeconds: number },
): Promise<void> {
  await db.query(
    `INSERT INTO auth.auth_failure_counters AS c (account_key, source_ip, failure_count, locked_until)
     SELECT key, $2, 1, CASE WHEN 1 >= $3 THEN now() + make_interval(secs => $4) END
     FROM unnest($1::text[]) AS key
     ON CONFLICT (account_key) DO UPDATE SET
       source_ip = EXCLUDED.source_ip,
       failure_count = CASE WHEN c.locked_until <= now() THEN 1 ELSE c.failure_count + 1 END,
       locked_until = CASE
         WHEN c.locked_until > now() THEN c.locked_until
         WHEN c.locked_until IS NULL AND c.failure_count + 1 >= $3 THEN now() + make_interval(secs => $4)
       END`,
    [keys, sourceIp, maxFailures, lockoutSeconds],
  );
}

/** Clears the keys' counters after a successful login. */
export async function clearFailures(db: Db, keys: string[]): Promise<void> {
  await db.query('DELETE FROM auth.auth_failure_counters WHERE account_key = ANY($1::text[])', [keys]);
}
