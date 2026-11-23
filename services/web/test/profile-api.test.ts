import { describe, expect, it, vi } from 'vitest';

import type { TokenStore } from '../src/client.ts';
import { httpProfileApi, phoneProblem } from '../src/profile-api.ts';

function tokens(): TokenStore {
  return { get: () => undefined, set: () => undefined };
}

type Call = [string, RequestInit];

function api(response: () => Response) {
  const fetchFn = vi.fn(async () => response());
  return {
    calls: () => fetchFn.mock.calls as unknown as Call[],
    client: httpProfileApi({ accessToken: () => 'acc', tokens: tokens(), fetch: fetchFn }),
  };
}

describe('httpProfileApi', () => {
  it('reads and updates the profile with the access token', async () => {
    const { client, calls } = api(() => Response.json({ displayName: 'Ada' }));

    await client.getProfile();
    await client.updateProfile({ displayName: 'Ada', contactPhone: null });

    expect(calls().map(([u, i]) => [i.method, u, i.body])).toEqual([
      ['GET', '/api/auth/profile', undefined],
      ['PUT', '/api/auth/profile', JSON.stringify({ displayName: 'Ada', contactPhone: null })],
    ]);
    expect(calls()[0]![1].headers).toMatchObject({ Authorization: 'Bearer acc' });
  });

  it('lists, adds, updates and deletes addresses', async () => {
    const { client, calls } = api(() => Response.json({ addresses: [] }));

    await client.listAddresses();
    await client.addAddress({ line1: 'x', line2: null, city: 'c', region: 'r', postalCode: '1', country: 'US' });
    await client.updateAddress('a 1', { isDefault: true });

    expect(calls().map(([u, i]) => [i.method, u])).toEqual([
      ['GET', '/api/auth/addresses'],
      ['POST', '/api/auth/addresses'],
      ['PUT', '/api/auth/addresses/a%201'],
    ]);
    const del = api(() => new Response(null, { status: 204 }));
    await del.client.deleteAddress('a1');
    expect(del.calls()[0]![1].method).toBe('DELETE');
  });

  it('verifies the email with the token', async () => {
    const { client, calls } = api(() => Response.json({ verified: true, userId: 'u' }));
    await client.verifyEmail('tok');
    expect(calls()[0]).toEqual([
      '/api/auth/verify',
      expect.objectContaining({ method: 'POST', body: '{"token":"tok"}' }),
    ]);
  });

  it('asks for a new verification code and reads each answer', async () => {
    const sent = api(() => Response.json({ emailVerified: false, expiresAt: '2026-11-24T10:00:00.000Z' }, { status: 202 }));
    await expect(sent.client.resendVerification()).resolves.toEqual({ status: 'sent', expiresAt: '2026-11-24T10:00:00.000Z' });
    expect(sent.calls()[0]).toEqual(['/api/auth/verify/resend', expect.objectContaining({ method: 'POST' })]);

    const verified = api(() => Response.json({ emailVerified: true }));
    await expect(verified.client.resendVerification()).resolves.toEqual({ status: 'verified' });

    const wait = api(() =>
      Response.json(
        { error: { code: 'RATE_LIMITED', message: 'x', details: { retryAfterSeconds: 42 } } },
        { status: 429, headers: { 'Retry-After': '42' } },
      ),
    );
    await expect(wait.client.resendVerification()).resolves.toEqual({ status: 'wait', seconds: 42 });

    // The gateway's own limit has only the header.
    const gateway = api(() =>
      Response.json({ error: { code: 'RATE_LIMITED', message: 'x', details: {} } }, { status: 429, headers: { 'Retry-After': '7' } }),
    );
    await expect(gateway.client.resendVerification()).resolves.toEqual({ status: 'wait', seconds: 7 });
  });

  it('explains EMAIL_NOT_VERIFIED and carries field errors', async () => {
    const unverified = api(() =>
      Response.json({ error: { code: 'EMAIL_NOT_VERIFIED', message: 'x', details: {} } }, { status: 403 }),
    );
    await expect(unverified.client.getProfile()).rejects.toMatchObject({ code: 'EMAIL_NOT_VERIFIED' });

    const invalid = api(() =>
      Response.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'x',
            details: { fields: { contactPhone: 'must be a phone number' } },
          },
        },
        { status: 400 },
      ),
    );
    await expect(invalid.client.updateProfile({ contactPhone: 'x' })).rejects.toMatchObject({
      fields: { contactPhone: 'must be a phone number' },
    });
  });
});

describe('phoneProblem', () => {
  it('accepts phone formats and empty, rejects the rest', () => {
    expect(phoneProblem('+1 (256) 555-0142')).toBeUndefined();
    expect(phoneProblem('256.555.0142')).toBeUndefined();
    expect(phoneProblem('')).toBeUndefined();
    expect(phoneProblem('call me')).toBeDefined();
    expect(phoneProblem('12')).toBeDefined();
  });
});
