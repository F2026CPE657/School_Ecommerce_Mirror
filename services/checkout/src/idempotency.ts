import { createHash } from 'node:crypto';

import { ApiError } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

import type { Identity } from './identity.ts';
import { identityKey } from './identity.ts';

// ICD §9.6: confirmOrder is idempotent per Idempotency-Key for 24 hours. A
// retry with the same key, body, and caller gets the original 201 response
// back instead of placing a second order or charging twice (TC-REL-002).

/** Hashes of who sent the request and what it said. */
export interface RequestFingerprint {
  identityHash: string;
  requestHash: string;
}

export function fingerprint(identity: Identity, body: unknown): RequestFingerprint {
  return { identityHash: sha256(identityKey(identity)), requestHash: sha256(JSON.stringify(body)) };
}

/**
 * The stored response for `key`, or null if the key is new (or older than 24
 * hours). Throws 409 IDEMPOTENCY_KEY_REUSED if the key was used by a
 * different caller or with a different body.
 */
export async function findStoredResponse<T>(db: Db, key: string, fp: RequestFingerprint): Promise<T | null> {
  const { rows } = await db.query(
    `SELECT identity_hash AS "identityHash", request_hash AS "requestHash", response
     FROM idempotency_keys
     WHERE key = $1 AND created_at > now() - interval '24 hours'`,
    [key],
  );
  const row = rows[0] as (RequestFingerprint & { response: T }) | undefined;
  if (!row) return null;
  if (row.identityHash !== fp.identityHash || row.requestHash !== fp.requestHash) {
    throw new ApiError(409, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was used with a different request.');
  }
  return row.response;
}

/** Saves the response in the same transaction as the order it describes. */
export async function storeResponse(
  tx: Db,
  key: string,
  fp: RequestFingerprint,
  orderId: string,
  response: unknown,
): Promise<void> {
  // A key older than the 24-hour window may be reused.
  await tx.query(`DELETE FROM idempotency_keys WHERE key = $1 AND created_at <= now() - interval '24 hours'`, [key]);
  await tx.query(
    `INSERT INTO idempotency_keys (key, identity_hash, request_hash, order_id, response)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [key, fp.identityHash, fp.requestHash, orderId, JSON.stringify(response)],
  );
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
