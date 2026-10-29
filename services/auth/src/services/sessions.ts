import { randomUUID } from 'node:crypto';

import bcrypt from 'bcryptjs';

import { accountLocked, invalidCredentials, tokenInvalid } from '../errors.ts';
import { clearFailures, isLocked, recordFailure } from '../repositories/lockout.ts';
import { findUserByActiveRefreshToken, insertRefreshToken, revokeRefreshToken } from '../repositories/tokens.ts';
import { findUserByEmail } from '../repositories/users.ts';
import { signAccessToken, signRefreshToken, verifyRefreshToken } from '../tokens.ts';
import type { RefreshClaims } from '../tokens.ts';
import { requireUuidOr } from '../validation.ts';
import type { LoginInput } from '../validation.ts';
import { toUser } from './context.ts';
import type { ServiceContext } from './context.ts';

// Sessions: login, access-token refresh, and logout (AUTH-EXT-03..05; Auth
// Service ICD v1.2 §4.1, §4.3, §7.4, docs/icd/auth-service.md).
// FR-1.7: authenticate by email and password.
// FR-1.8, FR-1.9: issue access and refresh tokens on success.
// FR-1.12: reject invalid credentials.
// FR-1.13: same response whether email or password was wrong.
// FR-1.14: lock after three failures, per account and per source IP.
// FR-1.22: logout revokes the session's refresh token.

export function createSessionService({ db, config }: ServiceContext) {
  // FR-1.13: compared against when the email isn't registered, so a login for
  // an unknown email takes as long as one with a wrong password.
  let dummyHash: Promise<string> | undefined;
  const getDummyHash = () => (dummyHash ??= bcrypt.hash(randomUUID(), config.bcryptRounds));

  /** Signs a refresh token and records its jti so it can be revoked (Auth ICD §4.2 refresh_tokens). */
  async function issueRefreshToken(userId: string): Promise<string> {
    const { token, jti, iat, exp } = signRefreshToken(config, userId);
    await insertRefreshToken(db, { jti, userId, iat, exp });
    return token;
  }

  return {
    /** AUTH-EXT-03. `sourceIp` is the client's IP for the per-IP lockout. */
    async login({ email, password }: LoginInput, sourceIp: string) {
      // Auth ICD §7.4: failures are tracked per account AND per source IP.
      // Keying the account by email (not user id) treats unregistered emails the
      // same as registered ones, so lockouts reveal nothing about which exist.
      const keys = [`account:${email}`, `ip:${sourceIp}`];

      if (await isLocked(db, keys)) throw accountLocked();

      const user = await findUserByEmail(db, email);
      const passwordOk = await bcrypt.compare(password, user?.password_hash ?? (await getDummyHash()));

      if (!user || !passwordOk) {
        // Increment both counters and apply the lock in one atomic statement.
        await recordFailure(db, keys, sourceIp, {
          maxFailures: config.maxLoginFailures,
          lockoutSeconds: config.lockoutSeconds,
        });
        // Identical whichever of email/password was wrong.
        throw invalidCredentials();
      }

      await clearFailures(db, keys);
      return {
        accessToken: signAccessToken(config, user),
        refreshToken: await issueRefreshToken(user.id),
        tokenType: 'Bearer',
        expiresIn: config.accessTokenTtlSeconds,
        user: toUser(user),
      };
    },

    /**
     * AUTH-EXT-04. FR-1.9: renew an access token without re-entering
     * credentials. Any string that isn't a usable refresh token is 401
     * TOKEN_INVALID (TOKEN_EXPIRED if it has expired).
     */
    async refresh(refreshToken: string) {
      const claims = verifyRefreshToken(refreshToken, config.publicKey);
      // The signature proves we issued it; the table says whether it's been revoked.
      const user = await findUserByActiveRefreshToken(db, requireUuidOr(claims.jti, tokenInvalid), claims.sub);
      if (!user) throw tokenInvalid();

      // Fresh claims, so a newly verified email shows up in the new token.
      return { accessToken: signAccessToken(config, user), tokenType: 'Bearer', expiresIn: config.accessTokenTtlSeconds };
    },

    /**
     * AUTH-EXT-05. FR-1.22: revokes `refreshToken`, which must belong to
     * `userId` (the access token's subject). A bad, revoked, or someone
     * else's refresh token is 401 TOKEN_INVALID.
     */
    async logout(userId: string, refreshToken: string): Promise<void> {
      let claims: RefreshClaims;
      try {
        // An expired refresh token is harmless to revoke, so allow it.
        claims = verifyRefreshToken(refreshToken, config.publicKey, { ignoreExpiration: true });
      } catch {
        throw tokenInvalid();
      }
      if (claims.sub !== userId) throw tokenInvalid();

      if (!(await revokeRefreshToken(db, requireUuidOr(claims.jti, tokenInvalid), userId))) throw tokenInvalid();
    },
  };
}

export type SessionService = ReturnType<typeof createSessionService>;
