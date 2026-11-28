import bcrypt from 'bcryptjs';

import { emailAlreadyExists, oneTimeTokenExpired, oneTimeTokenInvalid, unauthorized } from '../errors.ts';
import { notify } from '../notifier.ts';
import {
  consumeVerificationToken,
  lastVerificationTokenIssuedAt,
  replaceVerificationToken,
  verificationTokenExists,
} from '../repositories/tokens.ts';
import { findUserById, insertUserWithVerificationToken } from '../repositories/users.ts';
import { hashOpaqueToken, newOpaqueToken } from '../tokens.ts';
import type { RegistrationInput } from '../validation.ts';
import { toUser } from './context.ts';
import type { ServiceContext } from './context.ts';

// Account creation and email verification (AUTH-EXT-01, AUTH-EXT-02; Auth
// Service ICD v1.2 §4.1, docs/icd/auth-service.md).
// FR-1.1: register with email, password, and display name.
// FR-1.3: email not already registered (409 EMAIL_ALREADY_EXISTS).
// FR-1.5: sends the email-verification message.
// FR-1.6: time-limited, single-use verification token.
// Beyond ICD v1.2: resending the verification email (POST /auth/verify/resend).

/** How long a user waits between verification emails. */
export const VERIFICATION_RESEND_COOLDOWN_SECONDS = 60;

export type ResendResult =
  | { status: 'already-verified' }
  | { status: 'sent'; expiresAt: Date }
  | { status: 'cooldown'; retryAfterSeconds: number };

export function createAccountService({ db, config, notifier }: ServiceContext) {
  return {
    /** AUTH-EXT-01: creates the account and emails its verification token. */
    async register({ email, displayName, password }: RegistrationInput) {
      const passwordHash = await bcrypt.hash(password, config.bcryptRounds);
      const { token, hash } = newOpaqueToken();
      // One statement, so the user never exists without a verification token.
      const row = await insertUserWithVerificationToken(
        db,
        { email, passwordHash, displayName },
        { hash, ttlSeconds: config.emailVerificationTtlSeconds },
      );
      if (!row) throw emailAlreadyExists();

      notify(notifier, {
        to: row.email,
        template: 'EMAIL_VERIFICATION',
        data: { displayName: row.display_name, token, expiresAt: row.token_expires_at.toISOString() },
      });
      return { user: toUser(row) };
    },

    /**
     * AUTH-EXT-02: consumes the token and marks the email verified. Unknown
     * is ONE_TIME_TOKEN_INVALID; used or expired is ONE_TIME_TOKEN_EXPIRED.
     */
    async verifyEmail(token: string) {
      const hash = hashOpaqueToken(token);
      const userId = await consumeVerificationToken(db, hash);
      if (userId) return { verified: true, userId };

      // Nothing consumed: tell unknown tokens apart from used/expired ones.
      throw (await verificationTokenExists(db, hash)) ? oneTimeTokenExpired() : oneTimeTokenInvalid();
    },

    /**
     * Emails the signed-in user a new verification token, retiring any unused
     * one, so a lost or expired code is never a dead end. At most one email per
     * VERIFICATION_RESEND_COOLDOWN_SECONDS; nothing is sent once verified.
     */
    async resendVerification(userId: string, now: Date = new Date()): Promise<ResendResult> {
      const user = await findUserById(db, userId);
      if (!user) throw unauthorized();
      if (user.email_verified) return { status: 'already-verified' };

      const ttl = config.emailVerificationTtlSeconds;
      const last = await lastVerificationTokenIssuedAt(db, user.id, ttl);
      if (last) {
        const waitMs = last.getTime() + VERIFICATION_RESEND_COOLDOWN_SECONDS * 1000 - now.getTime();
        if (waitMs > 0) return { status: 'cooldown', retryAfterSeconds: Math.ceil(waitMs / 1000) };
      }

      const { token, hash } = newOpaqueToken();
      const expiresAt = await replaceVerificationToken(db, user.id, hash, ttl);
      notify(notifier, {
        to: user.email,
        template: 'EMAIL_VERIFICATION',
        data: { displayName: user.display_name, token, expiresAt: expiresAt.toISOString() },
      });
      return { status: 'sent', expiresAt };
    },
  };
}

export type AccountService = ReturnType<typeof createAccountService>;
