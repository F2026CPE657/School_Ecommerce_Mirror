import type { Address } from '../validation.ts';

// The third-party address-validation service (ICD §5.7). Checkout reaches it
// only through AddressValidator, so a stub stands in until a real provider is
// chosen.

export type AddressValidationResult = 'VERIFIED' | 'NORMALIZED' | 'UNVERIFIED';

export type ValidatorAnswer =
  | { result: 'VERIFIED' | 'NORMALIZED'; address: Address }
  | { result: 'UNDELIVERABLE' };

export interface AddressValidator {
  /** Throws if the service is unreachable or fails. */
  validate(address: Address, signal: AbortSignal): Promise<ValidatorAnswer>;
}

/**
 * FR-4.3, TC-INT-006: asks the validator, but never lets an outage block
 * checkout. If it fails or takes longer than `timeoutMs`, the address is
 * accepted as entered and marked UNVERIFIED so the client can warn the
 * customer.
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
 * A stand-in validator for development and tests, following
 * test_data/23_test_inputs_checkout_address.csv:
 *
 * - line1 containing "Unreachable": behaves like an outage (TC-INT-006).
 * - line1 containing "Undeliverable": rejected as undeliverable.
 * - otherwise: region and postal code upper-cased and spacing tidied; the
 *   result is NORMALIZED if that changed anything, else VERIFIED (TC-INT-005).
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
