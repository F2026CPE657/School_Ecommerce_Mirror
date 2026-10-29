import type { Db } from '@ecommerce/shared';

import type { AuthConfig } from '../config.ts';
import type { AddressRow } from '../repositories/addresses.ts';
import type { UserRow } from '../repositories/users.ts';
import type { Notifier } from '../notifier.ts';

// What every Auth Service business-logic module is built from, and the API
// representations they return (docs/openapi/auth-service.yaml `User`,
// `Address`, `InternalAddress`; Auth Service ICD v1.2 Tables 5-4, 5-5).
// No SRS functional requirement of its own (layering per SDD v1.2 §2.1 /
// SRS v1.2 §3.6.4).

export interface ServiceContext {
  db: Db;
  config: AuthConfig;
  notifier: Notifier;
}

/** The OpenAPI `User` schema. Never includes the password hash. */
export function toUser(row: UserRow) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    emailVerified: row.email_verified,
    contactPhone: row.contact_phone,
    createdAt: row.created_at.toISOString(),
  };
}

/** The OpenAPI `InternalAddress` schema. */
export function toInternalAddress(row: AddressRow) {
  return {
    id: row.id,
    line1: row.line1,
    line2: row.line2,
    city: row.city,
    region: row.region,
    postalCode: row.postal_code,
    country: row.country,
  };
}

/** The OpenAPI `Address` schema. */
export function toAddress(row: AddressRow) {
  return { ...toInternalAddress(row), isDefault: row.is_default };
}
