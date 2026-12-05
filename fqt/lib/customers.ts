import { lit } from './catalog.ts';
import { api, expectStatus } from './http.ts';
import type { Caller } from './http.ts';
import { psqlValue } from './kube.ts';
import { emailedToken } from './mail.ts';
import { state, update } from './state.ts';
import type { CustomerRecord } from './state.ts';

// The simulated customers (fqt/README.md). Portion B creates C-01 to C-05 step
// by step; other portions call customer() to get one, which creates and
// verifies it if this run hasn't yet (so a portion can run on its own).

/** A password every customer can use: meets FR-1.4, and contains no email or display name. */
export const PASSWORD = 'Fqt!Pass2026';

/** A short ID for this run, so every email address is new (FQT_RUN_ID without punctuation). */
export function runTag(): string {
  return (process.env.FQT_RUN_ID ?? 'adhoc').replace(/[^a-z0-9]/gi, '').toLowerCase();
}

/** A unique email address for a label like "C-01". */
export function emailFor(label: string): string {
  return `${label.toLowerCase().replace(/[^a-z0-9]/g, '')}.${runTag()}@fqt.example.com`;
}

/**
 * emailFor(label) if no account has it yet; otherwise the same with a number
 * added (h8.<run>.2@...). For steps that register a new account, so running
 * their portion again in the same run (FQT_RUN_ID) doesn't hit "already exists".
 */
export function freshEmailFor(label: string): string {
  for (let n = 1; ; n++) {
    const email = n === 1 ? emailFor(label) : emailFor(label).replace('@', `.${n}@`);
    if (psqlValue(`SELECT count(*) FROM auth.users WHERE lower(email) = lower(${lit(email)});`) === '0') return email;
  }
}

export interface Customer extends CustomerRecord, Caller {
  label: string;
  refreshToken: string;
}

/** Registers an account (AUTH-EXT-01) and returns the 201 body's user. */
export async function register(email: string, password: string, displayName: string) {
  const res = await api('POST', '/auth/register', { body: { email, password, displayName } });
  expectStatus(res, 201);
  return res.body.user as { id: string; email: string; emailVerified: boolean };
}

/** Verifies an email address with the token Auth logged for it (AUTH-EXT-02). */
export async function verify(email: string): Promise<void> {
  const token = await emailedToken(email, 'EMAIL_VERIFICATION');
  expectStatus(await api('POST', '/auth/verify', { body: { token } }), 200);
}

/** Logs in (AUTH-EXT-03) and returns the tokens. */
export async function login(email: string, password: string) {
  const res = await api('POST', '/auth/login', { body: { email, password } });
  expectStatus(res, 200);
  return { accessToken: res.body.accessToken as string, refreshToken: res.body.refreshToken as string };
}

/** Saves a customer to the run state. */
export function remember(label: string, record: CustomerRecord): void {
  update((s) => {
    s.customers[label] = record;
  });
}

/**
 * A logged-in, verified customer: the one this run already has under
 * `label`, or a new one. Logs in fresh every time, so tokens are never stale.
 */
export async function customer(label: string): Promise<Customer> {
  let record = state().customers[label];
  if (!record) {
    const email = emailFor(label);
    const displayName = `Customer ${label}`;
    const user = await register(email, PASSWORD, displayName);
    await verify(email);
    record = { email, password: PASSWORD, displayName, id: user.id };
    remember(label, record);
  }
  return { label, ...record, ...(await login(record.email, record.password)) };
}
