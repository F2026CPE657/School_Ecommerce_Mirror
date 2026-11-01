import { forbidden, unauthorized } from '../errors.ts';
import { deleteAddress, findOwnedAddress, insertAddress, listAddresses, updateAddress } from '../repositories/addresses.ts';
import type { AddressRow } from '../repositories/addresses.ts';
import { requireAddressId } from '../validation.ts';
import type { AddressInput } from '../validation.ts';
import { toAddress, toInternalAddress } from './context.ts';
import type { ServiceContext } from './context.ts';

// Saved shipping addresses (AUTH-EXT-10..13, AUTH-INT-01; Auth Service ICD
// v1.2 §4.1, §4.5, §7.2, docs/icd/auth-service.md), owner-only (SRS v1.2
// §3.6.3).
// FR-1.16: view, add, update, and delete saved shipping addresses.
// FR-4.4: resolve the saved address selected at checkout.

export function createAddressService({ db }: ServiceContext) {
  /**
   * Loads an address, enforcing the IDOR rule (Auth ICD §7.2, SRS §3.6.3
   * owner-only access): its owner must be the token's subject. A malformed id,
   * an address that doesn't exist, and another user's address all get the same
   * 403 FORBIDDEN, checked before anything about the address is returned.
   */
  async function loadOwned(addressId: unknown, userId: string): Promise<AddressRow> {
    const row = await findOwnedAddress(db, requireAddressId(addressId), userId);
    if (!row) throw forbidden();
    return row;
  }

  return {
    loadOwned,

    /** AUTH-EXT-10: default first, then oldest first. */
    async list(userId: string) {
      return { addresses: (await listAddresses(db, userId)).map(toAddress) };
    },

    /** AUTH-EXT-11. `input` is a validated AddressCreateRequest (all required fields). */
    async create(userId: string, a: AddressInput) {
      try {
        const row = await insertAddress(db, userId, {
          line1: a.line1!,
          line2: a.line2,
          city: a.city!,
          region: a.region!,
          postalCode: a.postalCode!,
          country: a.country!,
          isDefault: a.isDefault ?? false,
        });
        return toAddress(row);
      } catch (err) {
        // A valid token for an account that no longer exists (the insert
        // violates the addresses → users foreign key): 401, as on the profile
        // endpoints (Auth ICD §6), not a 500.
        if ((err as { code?: string }).code === '23503') throw unauthorized();
        throw err;
      }
    },

    /** AUTH-EXT-12: `existing` comes from loadOwned. */
    async update(existing: AddressRow, userId: string, a: AddressInput) {
      const row = await updateAddress(db, existing.id, userId, {
        line1: a.line1 ?? null,
        setLine2: a.hasLine2,
        line2: a.line2,
        city: a.city ?? null,
        region: a.region ?? null,
        postalCode: a.postalCode ?? null,
        isDefault: a.isDefault ?? null,
        country: a.country ?? null,
      });
      // Deleted between the ownership check and the update: the same uniform 403.
      if (!row) throw forbidden();
      return toAddress(row);
    },

    /** AUTH-EXT-13: the uniform 403 unless the user owns the address. */
    async remove(addressId: unknown, userId: string): Promise<void> {
      const existing = await loadOwned(addressId, userId);
      await deleteAddress(db, existing.id, userId);
    },

    /** AUTH-INT-01: the address without isDefault, owner-only. */
    async getInternal(addressId: unknown, userId: string) {
      return toInternalAddress(await loadOwned(addressId, userId));
    },
  };
}

export type AddressService = ReturnType<typeof createAddressService>;
