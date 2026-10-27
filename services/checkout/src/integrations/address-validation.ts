import type { Address } from '../validation.ts';

// ICD v1.2 gap: this whole module is from ICD v1.0. Checkout ICD v1.2 §5.7
// ("Withdrawn: Address Validation Service") withdrew
// the external address-validation service: FR-4.3 now requires local format
// (regular-expression) checks only, done in validation.ts. The
// addressValidation field and ADDRESS_UNDELIVERABLE error are removed in
// v1.2, and the STP address-validation test cases are retired. Delete this
// module when the code is brought up to v1.2.
// No SRS v1.2 functional requirement (docs/srs.md); FR-4.3's checks are in
// validation.ts.

export type AddressValidationResult = 'VERIFIED' | 'NORMALIZED' | 'UNVERIFIED';

export type ValidatorAnswer =
  | { result: 'VERIFIED' | 'NORMALIZED'; address: Address }
  | { result: 'UNDELIVERABLE' };

export interface AddressValidator {
  /** Throws if the service is unreachable or fails. */
  validate(address: Address, signal: AbortSignal): Promise<ValidatorAnswer>;
}

/**
 * ICD v1.0 behaviour: asks the validator, but never lets an outage block
 * checkout. If it fails or takes longer than `timeoutMs`, the address is
 * accepted as entered and marked UNVERIFIED.
 */
export async function validateAddress(
  validator: AddressValidator,
  address: Address,
  timeoutMs: number,
): Promise<{ result: AddressValidationResult; address: Address } | { result: 'UNDELIVERABLE' }> {
  try {
    return await validator.validate(address, AbortSignal.timeout(timeoutMs));
  } catch (err) {
    console.warn('address validation unavailable; continuing UNVERIFIED:', (err as Error).message);
    return { result: 'UNVERIFIED', address };
  }
}

/**
 * ICD v1.0 stand-in validator for development and tests, following
 * test_data/23_test_inputs_checkout_address.csv (on the test-data branch;
 * not in this tree):
 *
 * - line1 containing "Unreachable": behaves like an outage.
 * - line1 containing "Undeliverable": rejected as undeliverable.
 * - otherwise: region and postal code upper-cased and spacing tidied; the
 *   result is NORMALIZED if that changed anything, else VERIFIED.
 */
export function createStubAddressValidator(): AddressValidator {
  return {
    async validate(address) {
      if (/unreachable/i.test(address.line1)) throw new Error('address validation service unreachable');
      if (/undeliverable/i.test(address.line1)) return { result: 'UNDELIVERABLE' };
      const normalized: Address = {
        ...address,
        region: address.region.toUpperCase(),
        postalCode: address.postalCode.toUpperCase().replace(/\s+/g, ' '),
        city: address.city.replace(/\s+/g, ' '),
      };
      const changed = JSON.stringify(normalized) !== JSON.stringify(address);
      return { result: changed ? 'NORMALIZED' : 'VERIFIED', address: normalized };
    },
  };
}
