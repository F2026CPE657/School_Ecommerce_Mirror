import { createHash } from 'node:crypto';

import { ApiError } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

import type { Identity } from './identity.ts';
import { identityKey } from './identity.ts';

// Replay and double-submission protection (ICD v1.2 §9.6, §8.1).
// CHK-EXT-05 requires an Idempotency-Key. The first request with a key is
// processed and its response stored with a hash of the request body and the
// caller identity. A repeat within 24 hours with the same body and identity
// returns the stored response; a repeat with a different body or identity
// returns 409 IDEMPOTENCY_KEY_REUSED. A client that loses the response to a
// successful confirmation can therefore retry safely (TC-CHK-016).
// Stored in idempotency_keys (§5.2): key, identity_ref, request_hash,
// response_status (always 201), response_body, created_at, expires_at
// (created_at + 24 hours).
// No SRS functional requirement (SRS v1.2, docs/srs.md §3.6.1 reliability).
// "ICD" and bare § references here are to the Checkout/Order Service ICD
// v1.2 (docs/icd/checkout-order-service.md); TC numbers are STP v1.1.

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
    `SELECT identity_ref AS "identityHash", request_hash AS "requestHash", response_body AS response
     FROM idempotency_keys
     WHERE key = $1 AND expires_at > now()`,
    [key],
  );
  const row = rows[0] as (RequestFingerprint & { response: T }) | undefined;
  if (!row) return null;
  if (row.identityHash !== fp.identityHash || row.requestHash !== fp.requestHash) {
    throw new ApiError('IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was used with a different request.');
  }
  return row.response;
}

/**
 * §4.3 step 3: records the successful (201) confirmation inside the order
 * transaction; it expires 24 hours later.
 */
export async function storeResponse(tx: Db, key: string, fp: RequestFingerprint, response: unknown): Promise<void> {
  // A key past its 24-hour window may be reused.
  await tx.query('DELETE FROM idempotency_keys WHERE key = $1 AND expires_at <= now()', [key]);
  await tx.query(
    `INSERT INTO idempotency_keys (key, identity_ref, request_hash, response_status, response_body, expires_at)
     VALUES ($1, $2, $3, 201, $4::jsonb, now() + interval '24 hours')`,
    [key, fp.identityHash, fp.requestHash, JSON.stringify(response)],
  );
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
