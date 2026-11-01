import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';

import type { AddressService } from '../services/addresses.ts';
import { readAddress } from '../validation.ts';
import { authClaims } from './access.ts';

// /auth/addresses routes (AUTH-EXT-10..13; docs/openapi/auth-service.yaml,
// Auth Service ICD v1.2 §4.1, §7.2, docs/icd/auth-service.md). Mounted under
// /auth. A malformed, missing, or non-owned address id is the uniform 403.
// FR-1.16: view, add, update, and delete saved shipping addresses.
// FR-4.3 (in part), FR-4.4: validated addresses a registered user picks from.

export function createAddressRouter({
  addresses,
  requireAccessToken,
}: {
  addresses: AddressService;
  requireAccessToken: RequestHandler;
}): Router {
  const router = Router();

  // AUTH-EXT-10 list saved addresses
  // FR-1.16: view saved shipping addresses.
  // FR-4.4: the list a registered user picks a saved address from.
  router.get('/addresses', requireAccessToken, async (_req: Request, res: Response) => {
    res.json(await addresses.list(authClaims(res).sub));
  });

  // AUTH-EXT-11 add saved address
  // FR-1.16: add a saved shipping address.
  // FR-4.3 (in part): fields, ISO 3166-1 alpha-2 country, per-country postal code.
  router.post('/addresses', requireAccessToken, async (req: Request, res: Response) => {
    const input = readAddress(req.body);
    res.status(201).json(await addresses.create(authClaims(res).sub, input));
  });

  // AUTH-EXT-12 update saved address
  // FR-1.16: update a saved shipping address.
  router.put('/addresses/:addressId', requireAccessToken, async (req: Request, res: Response) => {
    const { sub } = authClaims(res);
    // Ownership (403) is checked before the body (400); the merged country and
    // postal code are what get validated.
    const existing = await addresses.loadOwned(req.params.addressId, sub);
    res.json(await addresses.update(existing, sub, readAddress(req.body, existing)));
  });

  // AUTH-EXT-13 delete saved address
  // FR-1.16: delete a saved shipping address.
  router.delete('/addresses/:addressId', requireAccessToken, async (req: Request, res: Response) => {
    await addresses.remove(req.params.addressId, authClaims(res).sub);
    res.status(204).end();
  });

  return router;
}
