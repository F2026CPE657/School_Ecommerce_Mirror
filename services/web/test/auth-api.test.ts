import { describe, expect, it, vi } from 'vitest';

import { AuthRequestError, httpAuthApi, loadSession, passwordRules, saveSession } from '../src/auth-api.ts';
import type { Session } from '../src/auth-api.ts';

const USER = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'ada@example.com',
  displayName: 'Ada',
  emailVerified: false,
  contactPhone: null,
  createdAt: '2026-11-03T00:00:00Z',
};

const SESSION: Session = { accessToken: 'acc', refreshToken: 'ref', expiresIn: 900, user: USER };

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('httpAuthApi', () => {
  it('registers through /api/auth/register and returns the user', async () => {
    const fetchFn = vi.fn(async () => json(201, { user: USER }));
    const input = { email: 'ada@example.com', displayName: 'Ada', password: 'Str0ng!pass' };

    expect(await httpAuthApi(fetchFn).register(input)).toEqual(USER);
    expect(fetchFn).toHaveBeenCalledWith('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  });

  it('signs in and returns the tokens and user', async () => {
    const fetchFn = vi.fn(async () => json(200, { ...SESSION, tokenType: 'Bearer' }));

    expect(await httpAuthApi(fetchFn).login({ email: 'ada@example.com', password: 'x' })).toEqual(SESSION);
  });

  it('signs out with the bearer token and the refresh token', async () => {
    const fetchFn = vi.fn(async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) => new Response(null, { status: 204 }));

    await httpAuthApi(fetchFn).logout(SESSION);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('/api/auth/logout');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer acc' });
    expect(init?.body).toBe(JSON.stringify({ refreshToken: 'ref' }));
  });

  it('carries the field errors of a VALIDATION_ERROR', async () => {
    const fetchFn = vi.fn(async () =>
      json(400, {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'One or more fields are invalid.',
          details: { fields: { email: 'must be a valid email address' } },
        },
      }),
    );

    const err = await httpAuthApi(fetchFn)
      .register({ email: 'x', displayName: 'A', password: 'p' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AuthRequestError);
    expect(err).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      fields: { email: 'must be a valid email address' },
    });
  });

  it('words known error codes for people', async () => {
    const fetchFn = vi.fn(async () =>
      json(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.', details: {} } }),
    );

    await expect(httpAuthApi(fetchFn).login({ email: 'a', password: 'b' })).rejects.toThrow(
      'Incorrect email or password.',
    );
  });

  it('says the server is down on a 5xx without an envelope', async () => {
    const fetchFn = vi.fn(async () => new Response('Bad Gateway', { status: 502 }));

    await expect(httpAuthApi(fetchFn).login({ email: 'a', password: 'b' })).rejects.toThrow(/having trouble/);
  });

  it('says the server is unreachable when fetch itself fails', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });

    await expect(httpAuthApi(fetchFn).login({ email: 'a', password: 'b' })).rejects.toMatchObject({ status: 0 });
  });
});

describe('passwordRules', () => {
  const failing = (password: string, email = 'ada@example.com', name = 'Ada Lovelace') =>
    passwordRules(password, email, name)
      .filter((r) => !r.ok)
      .map((r) => r.label);

  it('passes a strong password', () => {
    expect(failing('Gr33n!Tea')).toEqual([]);
  });

  it('lists every rule an empty password breaks', () => {
    expect(failing('')).toHaveLength(6);
  });

  it('rejects a password containing the email local part', () => {
    expect(failing('Ada@1234x', 'ada@example.com', 'Bob')).toEqual(["Doesn't contain your email or name"]);
  });
});

describe('session storage', () => {
  function memoryStorage(): Storage {
    const data = new Map<string, string>();
    return {
      get length() {
        return data.size;
      },
      clear: () => data.clear(),
      getItem: (k) => data.get(k) ?? null,
      key: (i) => [...data.keys()][i] ?? null,
      removeItem: (k) => void data.delete(k),
      setItem: (k, v) => void data.set(k, v),
    };
  }

  it('saves, loads and clears the session', () => {
    const storage = memoryStorage();
    saveSession(SESSION, storage);
    expect(loadSession(storage)).toEqual(SESSION);
    saveSession(undefined, storage);
    expect(loadSession(storage)).toBeUndefined();
  });

  it('copes with storage that throws or holds junk', () => {
    const broken = {
      ...memoryStorage(),
      getItem: () => '{not json',
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(loadSession(broken)).toBeUndefined();
    expect(() => saveSession(SESSION, broken)).not.toThrow();
  });
});
