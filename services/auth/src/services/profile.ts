import { emailNotVerified, unauthorized } from '../errors.ts';
import { findUserById, updateUserProfile } from '../repositories/users.ts';
import type { UserRow } from '../repositories/users.ts';
import type { ProfileUpdateInput } from '../validation.ts';
import { toUser } from './context.ts';
import type { ServiceContext } from './context.ts';

// The customer's profile (AUTH-EXT-08, AUTH-EXT-09; Auth Service ICD v1.2
// §4.1, docs/icd/auth-service.md).
// FR-1.15: view and update name and contact details.
// FR-1.6: 403 EMAIL_NOT_VERIFIED until the email is verified.

export function createProfileService({ db }: ServiceContext) {
  /**
   * FR-1.6: the profile endpoints (AUTH-EXT-08/09) require a verified email.
   * users.email_verified is read at request time, so a token issued before
   * verification works once the email is verified, without a refresh.
   */
  async function loadVerifiedUser(userId: string): Promise<UserRow> {
    const user = await findUserById(db, userId);
    // A valid token for an account that no longer exists.
    if (!user) throw unauthorized();
    if (!user.email_verified) throw emailNotVerified();
    return user;
  }

  return {
    /** Throws unless the user exists and has verified their email (FR-1.6). */
    async requireVerified(userId: string): Promise<void> {
      await loadVerifiedUser(userId);
    },

    /** AUTH-EXT-08: the full profile. */
    async get(userId: string) {
      return toUser(await loadVerifiedUser(userId));
    },

    /**
     * AUTH-EXT-09: applies the change and returns the full profile (the same
     * User shape as AUTH-EXT-08). The caller checks requireVerified first.
     */
    async update(userId: string, input: ProfileUpdateInput) {
      const user = await updateUserProfile(db, userId, {
        displayName: input.displayName ?? null,
        setContactPhone: input.hasContactPhone,
        contactPhone: input.contactPhone ?? null,
      });
      if (!user) throw unauthorized();
      return toUser(user);
    },
  };
}

export type ProfileService = ReturnType<typeof createProfileService>;
