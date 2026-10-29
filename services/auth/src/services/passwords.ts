import bcrypt from 'bcryptjs';

import { oneTimeTokenExpired, oneTimeTokenInvalid } from '../errors.ts';
import { notify } from '../notifier.ts';
import { findPasswordResetToken, insertPasswordResetToken, resetPasswordWithToken } from '../repositories/tokens.ts';
import { findUserByEmail } from '../repositories/users.ts';
import { hashOpaqueToken, newOpaqueToken } from '../tokens.ts';
import { assertPasswordPolicy } from '../validation.ts';
import type { ServiceContext } from './context.ts';

// Password reset (AUTH-EXT-06, AUTH-EXT-07; Auth Service ICD v1.2 §4.1, §4.2,
// docs/icd/auth-service.md).
// FR-1.17: email a password-reset link to the registered address.
// FR-1.18: set a new password with a time-limited, single-use reset token.
// FR-1.4: the new password must meet the password policy.

export function createPasswordService({ db, config, notifier }: ServiceContext) {
  return {
    /**
     * AUTH-EXT-06: emails a reset token if the account exists. The caller
     * responds identically either way, so this can't be used to discover
     * accounts.
     */
    async requestReset(email: string): Promise<void> {
      const user = await findUserByEmail(db, email);
      if (!user) return;
      const { token, hash } = newOpaqueToken();
      const expiresAt = await insertPasswordResetToken(db, hash, user.id, config.passwordResetTtlSeconds);
      notify(notifier, {
        to: user.email,
        template: 'PASSWORD_RESET',
        data: { displayName: user.display_name, token, expiresAt: expiresAt.toISOString() },
      });
    },

    /**
     * AUTH-EXT-07: unknown token is ONE_TIME_TOKEN_INVALID, used or expired is
     * ONE_TIME_TOKEN_EXPIRED; then the FR-1.4 policy (VALIDATION_ERROR on
     * newPassword). Success revokes every refresh token of the account.
     */
    async confirmReset(token: string, newPassword: string): Promise<void> {
      const hash = hashOpaqueToken(token);
      const found = await findPasswordResetToken(db, hash);
      if (!found) throw oneTimeTokenInvalid();
      if (!found.usable) throw oneTimeTokenExpired();

      // A policy failure leaves the token unused, so the user can try again.
      assertPasswordPolicy('newPassword', newPassword, found.email, found.display_name);

      const passwordHash = await bcrypt.hash(newPassword, config.bcryptRounds);
      // Someone else used the token between our check and the update.
      if (!(await resetPasswordWithToken(db, hash, passwordHash))) throw oneTimeTokenExpired();
    },
  };
}

export type PasswordService = ReturnType<typeof createPasswordService>;
