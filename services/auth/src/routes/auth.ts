import { ApiError } from '@ecommerce/shared';
import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';

import type { AccountService } from '../services/accounts.ts';
import type { PasswordService } from '../services/passwords.ts';
import type { SessionService } from '../services/sessions.ts';
import {
  readEmail,
  readLogin,
  readNewPassword,
  readOneTimeToken,
  readRefreshToken,
  readRegistration,
} from '../validation.ts';
import { authClaims } from './access.ts';

// /auth account and session routes, public behind the API Gateway
// (AUTH-EXT-01..07; docs/openapi/auth-service.yaml, Auth Service ICD v1.2
// §4.1, docs/icd/auth-service.md). Parse the request, call the service,
// respond.
// FR-1.1–FR-1.14, FR-1.17, FR-1.18, FR-1.22 (per route below).

export function createAuthRouter({
  accounts,
  sessions,
  passwords,
  requireAccessToken,
}: {
  accounts: AccountService;
  sessions: SessionService;
  passwords: PasswordService;
  requireAccessToken: RequestHandler;
}): Router {
  const auth = Router();

  // AUTH-EXT-01 register account
  // FR-1.1: register with email, password, and display name.
  // FR-1.2, FR-1.4: email format and password policy checked.
  // FR-1.3: email not already registered (409 EMAIL_ALREADY_EXISTS).
  // FR-1.5: sends the email-verification message.
  // FR-1.6: issues the time-limited verification token.
  auth.post('/register', async (req: Request, res: Response) => {
    res.status(201).json(await accounts.register(readRegistration(req.body)));
  });

  // AUTH-EXT-02 verify email address
  // FR-1.6: verify the email via the time-limited, single-use token.
  auth.post('/verify', async (req: Request, res: Response) => {
    res.json(await accounts.verifyEmail(readOneTimeToken(req.body)));
  });

  // Beyond ICD v1.2: resend the verification email to the signed-in user.
  // FR-1.5, FR-1.6: a new time-limited token replaces any unused one, so a lost
  // or expired code can still be verified. 202 when sent; 200 with
  // emailVerified true if there is nothing to verify; 429 RATE_LIMITED (with
  // Retry-After) within a minute of the last email.
  auth.post('/verify/resend', requireAccessToken, async (_req: Request, res: Response) => {
    const result = await accounts.resendVerification(authClaims(res).sub);
    if (result.status === 'already-verified') {
      res.json({ emailVerified: true });
    } else if (result.status === 'cooldown') {
      res.set('Retry-After', String(result.retryAfterSeconds));
      throw new ApiError('RATE_LIMITED', 'A verification email was sent recently. Try again shortly.', {
        retryAfterSeconds: result.retryAfterSeconds,
      });
    } else {
      res.status(202).json({ emailVerified: false, expiresAt: result.expiresAt.toISOString() });
    }
  });

  // AUTH-EXT-03 authenticate (login)
  // FR-1.7: authenticate by email and password.
  // FR-1.8, FR-1.9: issue access and refresh tokens on success.
  // FR-1.12: reject invalid credentials.
  // FR-1.13: same response whether email or password was wrong.
  // FR-1.14: lock after three failures, per account and per source IP.
  auth.post('/login', async (req: Request, res: Response) => {
    const input = readLogin(req.body);
    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    res.json(await sessions.login(input, ip));
  });

  // AUTH-EXT-04 refresh access token
  // FR-1.9: renew an expired access token without re-entering credentials.
  // A refreshToken that is missing or not a string is 400 VALIDATION_ERROR;
  // any string that isn't a usable refresh token is 401 TOKEN_INVALID.
  auth.post('/refresh', async (req: Request, res: Response) => {
    res.json(await sessions.refresh(readRefreshToken(req.body)));
  });

  // AUTH-EXT-05 logout
  // FR-1.22: log out, invalidating the session's refresh token. A refreshToken
  // that is missing or not a string is 400 VALIDATION_ERROR; a bad, revoked, or
  // someone else's refresh token is 401 TOKEN_INVALID.
  auth.post('/logout', requireAccessToken, async (req: Request, res: Response) => {
    const refreshToken = readRefreshToken(req.body);
    await sessions.logout(authClaims(res).sub, refreshToken);
    res.status(204).end();
  });

  // AUTH-EXT-06 request password reset
  // FR-1.17: email a password-reset link to the registered address.
  auth.post('/password-reset/request', async (req: Request, res: Response) => {
    await passwords.requestReset(readEmail(req.body));
    // Identical either way, so this can't be used to discover accounts.
    res.status(202).json({ message: 'If an account with that email exists, a reset link has been sent.' });
  });

  // AUTH-EXT-07 confirm password reset
  // FR-1.18: set a new password with a time-limited, single-use reset token.
  // FR-1.4: the new password must meet the password policy.
  auth.post('/password-reset/confirm', async (req: Request, res: Response) => {
    // The token is checked first: a missing or over-long one is 400
    // ONE_TIME_TOKEN_INVALID whatever else is wrong with the body.
    const token = readOneTimeToken(req.body);
    const newPassword = readNewPassword(req.body);
    await passwords.confirmReset(token, newPassword);
    res.json({ success: true });
  });

  return auth;
}
