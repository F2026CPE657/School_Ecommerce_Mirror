import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';

import type { ProfileService } from '../services/profile.ts';
import { readProfileUpdate } from '../validation.ts';
import { authClaims } from './access.ts';

// /auth/profile routes (AUTH-EXT-08, AUTH-EXT-09; docs/openapi/auth-service.yaml,
// Auth Service ICD v1.2 §4.1, docs/icd/auth-service.md). Mounted under /auth.
// FR-1.15: view and update profile information.
// FR-1.6: 403 EMAIL_NOT_VERIFIED until the email is verified.

export function createProfileRouter({
  profile,
  requireAccessToken,
}: {
  profile: ProfileService;
  requireAccessToken: RequestHandler;
}): Router {
  const router = Router();

  // AUTH-EXT-08 retrieve profile
  // FR-1.15: view profile information.
  // FR-1.6: 403 EMAIL_NOT_VERIFIED until the email is verified.
  router.get('/profile', requireAccessToken, async (_req: Request, res: Response) => {
    res.json(await profile.get(authClaims(res).sub));
  });

  // AUTH-EXT-09 update profile
  // FR-1.15: update name and contact details; returns the full profile (the
  // same User shape as AUTH-EXT-08).
  // FR-1.6: 403 EMAIL_NOT_VERIFIED until the email is verified (checked
  // before the body is validated).
  router.put('/profile', requireAccessToken, async (req: Request, res: Response) => {
    const { sub } = authClaims(res);
    await profile.requireVerified(sub);
    res.json(await profile.update(sub, readProfileUpdate(req.body)));
  });

  return router;
}
