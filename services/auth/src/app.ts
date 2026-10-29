import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';

import { createHealthRouter, errorHandler, isBodyReadError, notFoundHandler } from '@ecommerce/shared';
import type { Db } from '@ecommerce/shared';

import { configFromEnv } from './config.ts';
import type { AuthConfig } from './config.ts';
import { oneTimeTokenInvalid } from './errors.ts';
import { consoleNotifier } from './notifier.ts';
import type { Notifier } from './notifier.ts';
import { requireAccessToken } from './routes/access.ts';
import { createAddressRouter } from './routes/addresses.ts';
import { createAuthRouter } from './routes/auth.ts';
import { createInternalRouter } from './routes/internal.ts';
import { createProfileRouter } from './routes/profile.ts';
import { createAccountService } from './services/accounts.ts';
import { createAddressService } from './services/addresses.ts';
import type { ServiceContext } from './services/context.ts';
import { createPasswordService } from './services/passwords.ts';
import { createProfileService } from './services/profile.ts';
import { createSessionService } from './services/sessions.ts';

// Implements docs/openapi/auth-service.yaml (the wire contract) and the Auth
// Service ICD v1.2, docs/icd/auth-service.md (schema, JWT scheme, policies).
// "Auth ICD" section and table references in this service are to that ICD.
//
// Implements SRS v1.2 (docs/srs.md) FR-1.1–FR-1.18 and FR-1.22: registration,
// email verification, login, tokens, lockout, profile, saved addresses,
// password reset, and logout; plus the internal saved-address lookup that
// Checkout uses for FR-4.4.
// FR-1.19–FR-1.21 (order history) belong to the Checkout/Order Service.
//
// This file is the composition root only (SDD v1.2 §2.1, SRS v1.2 §3.6.4):
// routes/ (parse, call, respond) → services/ (business rules) →
// repositories/ (all SQL). The requirement each piece implements is noted in
// that module.

export { configFromEnv } from './config.ts';
export type { AuthConfig } from './config.ts';
export { consoleNotifier } from './notifier.ts';
export type { NotificationPayload, Notifier } from './notifier.ts';
export { ISSUER, verifyRefreshToken } from './tokens.ts';
export type { RefreshClaims } from './tokens.ts';
export { passwordPolicyViolations } from './validation.ts';

export interface AuthOptions {
  /** Defaults to configFromEnv(). */
  config?: AuthConfig;
  /** Defaults to consoleNotifier. */
  notifier?: Notifier;
}

/**
 * Builds the Express app. The database, config, and notifier are injected so
 * tests can supply stubs.
 */
export function createApp(db: Db, { config = configFromEnv(), notifier = consoleNotifier }: AuthOptions = {}): Express {
  const app = express();
  app.set('trust proxy', config.trustProxy);

  app.use(createHealthRouter(db));
  app.use(express.json({ limit: '16kb' }));
  // AUTH-EXT-02 / AUTH-EXT-07: a body express.json() can't read (malformed
  // JSON, too large) carries no usable token, which those endpoints report as
  // 400 ONE_TIME_TOKEN_INVALID (Auth ICD §4.1) rather than the shared
  // handler's VALIDATION_ERROR.
  app.use(
    ['/auth/verify', '/auth/password-reset/confirm'],
    (err: unknown, _req: Request, _res: Response, next: NextFunction) => {
      next(isBodyReadError(err) ? oneTimeTokenInvalid() : err);
    },
  );

  // Business logic, one instance per app (each holds per-app state such as
  // the login timing-equalisation hash).
  const context: ServiceContext = { db, config, notifier };
  const accounts = createAccountService(context);
  const sessions = createSessionService(context);
  const passwords = createPasswordService(context);
  const profile = createProfileService(context);
  const addresses = createAddressService(context);
  const accessToken = requireAccessToken(config.publicKey);

  // /auth: public routes (behind the API Gateway).
  app.use('/auth', createAuthRouter({ accounts, sessions, passwords, requireAccessToken: accessToken }));
  app.use('/auth', createProfileRouter({ profile, requireAccessToken: accessToken }));
  app.use('/auth', createAddressRouter({ addresses, requireAccessToken: accessToken }));

  // /internal: service-to-service (Auth ICD §4.5), not routed by the API Gateway.
  app.use(
    '/internal',
    createInternalRouter({ addresses, internalApiKey: config.internalApiKey, requireAccessToken: accessToken }),
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
