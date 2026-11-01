import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';

import { requireInternalKey } from '@ecommerce/shared';

import type { AddressService } from '../services/addresses.ts';
import { authClaims } from './access.ts';

// /internal routes: service-to-service (Auth Service ICD v1.2 §4.5,
// docs/icd/auth-service.md), not routed by the API Gateway.
// FR-4.4: resolve the saved address selected at checkout.

export function createInternalRouter({
  addresses,
  internalApiKey,
  requireAccessToken,
}: {
  addresses: AddressService;
  internalApiKey: string;
  requireAccessToken: RequestHandler;
}): Router {
  const internal = Router();

  // Every internal route requires X-Internal-Key = INTERNAL_API_KEY (SDD
  // §4.5.2, Auth ICD §4.3); a missing or wrong key is 401 UNAUTHORIZED.
  internal.use(requireInternalKey(internalApiKey));

  // AUTH-INT-01. The caller (Checkout/Order) sends X-Internal-Key and forwards
  // the end user's bearer access token, so `sub` is the user on whose behalf
  // it's asking (Auth ICD §4.5). A malformed, missing, or non-owned address is
  // the uniform 403 FORBIDDEN (Auth ICD §7.2).
  // FR-4.4: resolve the saved address selected at checkout.
  internal.get('/auth/addresses/:addressId', requireAccessToken, async (req: Request, res: Response) => {
    res.json(await addresses.getInternal(req.params.addressId, authClaims(res).sub));
  });

  return internal;
}
