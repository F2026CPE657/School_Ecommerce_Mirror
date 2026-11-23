import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';

import { AuthRequestError } from './auth-api.ts';
import type { User } from './auth-api.ts';
import { Field, inputProps } from './AuthPages.tsx';
import { addressProblems, COUNTRIES, formatAddress } from './checkout-api.ts';
import type { SavedAddress } from './checkout-api.ts';
import { phoneProblem } from './profile-api.ts';
import type { AddressInput, ProfileApi } from './profile-api.ts';

// The signed-in user's profile page: their details (name, phone; the email
// is shown but can't be changed, Auth ICD AUTH-EXT-09) and their saved
// addresses (AUTH-EXT-10..13), which checkout offers. FR-1.15, FR-1.16.
// Until the email is verified Auth refuses all of it (FR-1.6), so the page
// offers to verify first.

type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'done'; data: T };

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Loads `fetch()` and again after `reload`; EMAIL_NOT_VERIFIED is reported, not shown as an error. */
function useLoad<T>(fetch: () => Promise<T>, deps: unknown[]) {
  const [load, setLoad] = useState<Load<T> | { status: 'unverified' }>({ status: 'loading' });
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    let current = true;
    fetch().then(
      (data) => current && setLoad({ status: 'done', data }),
      (err: unknown) => {
        if (!current) return;
        if (err instanceof AuthRequestError && err.code === 'EMAIL_NOT_VERIFIED') setLoad({ status: 'unverified' });
        else setLoad({ status: 'error', message: message(err) });
      },
    );
    return () => {
      current = false;
    };
    // `fetch` is a new function each render; `deps` say when to load again.
  }, [...deps, reloads]);
  return { load, setLoad, reload: () => setReloads((n) => n + 1) };
}

export function ProfilePage({
  api,
  email,
  onUserChange,
}: {
  api: ProfileApi;
  /** The signed-in user's email, for the "verify first" message. */
  email: string;
  /** The profile changed (e.g. the name), so the rest of the site can show it. */
  onUserChange: (user: User) => void;
}) {
  // Loaded separately: the details need a verified email, the addresses don't.
  const profile = useLoad(() => api.getProfile(), [api]);
  const addresses = useLoad(() => api.listAddresses(), [api]);

  return (
    <main className="profile-page">
      <h2>Your profile</h2>

      {profile.load.status === 'loading' && <p className="status">Loading…</p>}
      {profile.load.status === 'error' && <LoadError message={profile.load.message} onRetry={profile.reload} />}
      {profile.load.status === 'unverified' && <VerifyEmail api={api} email={email} onVerified={profile.reload} />}
      {profile.load.status === 'done' && (
        <Details
          api={api}
          user={profile.load.data}
          onSaved={(user) => {
            profile.setLoad({ status: 'done', data: user });
            onUserChange(user);
          }}
        />
      )}

      {addresses.load.status === 'error' && <LoadError message={addresses.load.message} onRetry={addresses.reload} />}
      {addresses.load.status === 'done' && (
        <Addresses api={api} addresses={addresses.load.data} onChanged={addresses.reload} />
      )}
    </main>
  );
}

function LoadError({ message: text, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <p className="status error" role="alert">
      {text}{' '}
      <button type="button" className="link" onClick={onRetry}>
        Try again
      </button>
    </p>
  );
}

// --- Verify the email first ---------------------------------------------------------

/** How long the page waits before offering another code (Auth allows one a minute). */
const RESEND_WAIT_SECONDS = 60;

/** Whole seconds until `deadline` (ms since epoch), ticking down once a second. */
function useSecondsUntil(deadline: number): number {
  // The tick only re-renders; the time is read fresh, so the first render
  // after a new deadline is already right.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (deadline <= Date.now()) return;
    const id = setInterval(() => {
      setTick((n) => n + 1);
      if (Date.now() >= deadline) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [deadline]);
  return Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
}

/** "It works for 24 hours." from the code's expiry time, or nothing if it can't be read. */
function validFor(expiresAt: string): string {
  const hours = Math.round((Date.parse(expiresAt) - Date.now()) / 3_600_000);
  if (!Number.isFinite(hours) || hours < 1) return '';
  return ` It works for ${hours} ${hours === 1 ? 'hour' : 'hours'}.`;
}

/**
 * Two steps: first send a code (or say you already have one), then type it
 * in, with "Resend code" for a lost or expired one.
 */
function VerifyEmail({ api, email, onVerified }: { api: ProfileApi; email: string; onVerified: () => void }) {
  const [step, setStep] = useState<'start' | 'enter'>('start');
  const [notice, setNotice] = useState<string>();
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string>();
  const [resendAt, setResendAt] = useState(0);
  const wait = useSecondsUntil(resendAt);

  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function sendCode() {
    setSending(true);
    setSendError(undefined);
    try {
      const result = await api.resendVerification();
      if (result.status === 'verified') {
        onVerified();
        return;
      }
      if (result.status === 'sent') {
        setNotice(`We sent a new code to ${email}.${validFor(result.expiresAt)} Any earlier code no longer works.`);
        setResendAt(Date.now() + RESEND_WAIT_SECONDS * 1000);
        setToken('');
        setError(undefined);
      } else {
        setNotice(`We sent a code to ${email} moments ago. Check your inbox, including spam.`);
        setResendAt(Date.now() + result.seconds * 1000);
      }
      setStep('enter');
    } catch (err) {
      setSendError(message(err));
    } finally {
      setSending(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api.verifyEmail(token.trim());
      onVerified();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  const sendFailed = sendError && (
    <p className="status error" role="alert">
      {sendError}
    </p>
  );

  return (
    <section className="profile-card" aria-labelledby="verify-heading">
      <h3 id="verify-heading">Verify your email address</h3>

      {step === 'start' ? (
        <>
          <p>
            To see and edit your name and phone number, verify <strong>{email}</strong>. We'll email you a
            verification code to enter here. Your saved addresses work either way.
          </p>
          <div className="verify-actions">
            <button type="button" onClick={sendCode} disabled={sending}>
              {sending ? 'Sending…' : 'Send code'}
            </button>
            <button type="button" className="link" onClick={() => setStep('enter')}>
              I already have a code
            </button>
          </div>
          {sendFailed}
        </>
      ) : (
        <>
          <p role="status">{notice ?? `Enter the verification code we emailed to ${email}.`}</p>
          <form className="verify-form" onSubmit={submit} noValidate>
            <Field id="verify-token" label="Verification code from the email" error={error}>
              <input
                {...inputProps('verify-token', error)}
                autoComplete="one-time-code"
                spellCheck={false}
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </Field>
            <button type="submit" disabled={busy || !token.trim()}>
              {busy ? 'Verifying…' : 'Verify email'}
            </button>
          </form>
          <p className="verify-resend">
            Didn't get it, or did it expire?{' '}
            <button type="button" className="link" onClick={sendCode} disabled={sending || wait > 0}>
              {sending ? 'Sending…' : wait > 0 ? `Resend code in ${wait}s` : 'Resend code'}
            </button>
          </p>
          {sendFailed}
        </>
      )}

      <p className="summary-note">
        Development: no real email is sent yet. The code is printed in the Auth service's log:{' '}
        <code>npm run integrate:logs -- auth</code> for the Docker setup, or the <code>npm run dev:auth</code> terminal.
      </p>
    </section>
  );
}

// --- Name, phone, email ----------------------------------------------------------------

function Details({ api, user, onSaved }: { api: ProfileApi; user: User; onSaved: (user: User) => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(user.displayName);
  const [phone, setPhone] = useState(user.contactPhone ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);

  function startEditing() {
    setName(user.displayName);
    setPhone(user.contactPhone ?? '');
    setError(undefined);
    setFields({});
    setSaved(false);
    setEditing(true);
  }

  const nameProblem = !name.trim() ? 'Enter your name.' : undefined;
  const phoneIssue = phoneProblem(phone);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (nameProblem || phoneIssue) return;
    setBusy(true);
    setError(undefined);
    setFields({});
    try {
      const next = await api.updateProfile({ displayName: name.trim(), contactPhone: phone.trim() || null });
      onSaved(next);
      setEditing(false);
      setSaved(true);
    } catch (err) {
      setError(message(err));
      if (err instanceof AuthRequestError) setFields(err.fields);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="profile-card" aria-labelledby="details-heading">
      <div className="profile-card-head">
        <h3 id="details-heading">Account details</h3>
        {!editing && (
          <button type="button" className="secondary" onClick={startEditing}>
            Edit
          </button>
        )}
      </div>

      {saved && !editing && (
        <p className="notice" role="status">
          Your details have been saved.
        </p>
      )}

      {editing ? (
        <form className="profile-form" onSubmit={submit} noValidate>
          <Field id="profile-name" label="Name" error={nameProblem ?? fields.displayName}>
            <input
              {...inputProps('profile-name', nameProblem ?? fields.displayName)}
              autoComplete="name"
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field id="profile-phone" label="Phone (optional)" error={phoneIssue ?? fields.contactPhone}>
            <input
              {...inputProps('profile-phone', phoneIssue ?? fields.contactPhone)}
              type="tel"
              autoComplete="tel"
              maxLength={32}
              placeholder="+1 (256) 555-0142"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </Field>
          <div className="field">
            <span className="field-label">Email</span>
            <p className="readonly">{user.email}</p>
            <span className="summary-note">Your email address can't be changed.</span>
          </div>
          {error && (
            <p className="status error" role="alert">
              {error}
            </p>
          )}
          <div className="step-actions">
            <button type="button" className="secondary" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button type="submit" disabled={busy || Boolean(nameProblem || phoneIssue)}>
              {busy ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </form>
      ) : (
        <dl className="profile-facts">
          <div>
            <dt>Name</dt>
            <dd>{user.displayName}</dd>
          </div>
          <div>
            <dt>Email</dt>
            <dd>
              {user.email}{' '}
              <span className={user.emailVerified ? 'tag' : 'tag warn'}>
                {user.emailVerified ? 'Verified' : 'Not verified'}
              </span>
            </dd>
          </div>
          <div>
            <dt>Phone</dt>
            <dd>{user.contactPhone ?? <span className="muted">Not set</span>}</dd>
          </div>
          <div>
            <dt>Member since</dt>
            <dd>{new Date(user.createdAt).toLocaleDateString(undefined, { dateStyle: 'long' })}</dd>
          </div>
        </dl>
      )}
    </section>
  );
}

// --- Saved addresses -------------------------------------------------------------------

function Addresses({
  api,
  addresses,
  onChanged,
}: {
  api: ProfileApi;
  addresses: SavedAddress[];
  onChanged: () => void;
}) {
  /** 'new', an address id being edited, or nothing. */
  const [editing, setEditing] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();

  async function run(id: string, change: () => Promise<unknown>) {
    setBusy(id);
    setError(undefined);
    try {
      await change();
      setConfirmDelete(undefined);
      onChanged();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <section className="profile-card" aria-labelledby="addresses-heading">
      <div className="profile-card-head">
        <h3 id="addresses-heading">Saved addresses</h3>
        {editing !== 'new' && (
          <button type="button" className="secondary" onClick={() => setEditing('new')}>
            Add address
          </button>
        )}
      </div>
      <p className="summary-note">Checkout offers these, with your default address chosen first.</p>

      {error && (
        <p className="status error" role="alert">
          {error}
        </p>
      )}

      {editing === 'new' && (
        <AddressForm
          title="New address"
          initial={{ ...EMPTY, isDefault: addresses.length === 0 }}
          onCancel={() => setEditing(undefined)}
          onSave={async (address) => {
            await api.addAddress(address);
            setEditing(undefined);
            onChanged();
          }}
        />
      )}

      {addresses.length === 0 && editing !== 'new' && <p className="status">You haven't saved any addresses yet.</p>}

      <ul className="address-list">
        {addresses.map((a) =>
          editing === a.id ? (
            <li key={a.id}>
              <AddressForm
                title="Edit address"
                initial={a}
                onCancel={() => setEditing(undefined)}
                onSave={async (address) => {
                  await api.updateAddress(a.id, address);
                  setEditing(undefined);
                  onChanged();
                }}
              />
            </li>
          ) : (
            <li key={a.id} className="address-item" aria-busy={busy === a.id}>
              <div>
                <p className="address-text">
                  {formatAddress(a)}
                  {a.isDefault && <span className="tag">Default</span>}
                </p>
              </div>
              {confirmDelete === a.id ? (
                <div className="address-actions" role="group" aria-label="Confirm delete">
                  <span>Delete this address?</span>
                  <button
                    type="button"
                    className="danger"
                    disabled={Boolean(busy)}
                    onClick={() => run(a.id, () => api.deleteAddress(a.id))}
                  >
                    Delete
                  </button>
                  <button type="button" className="link" onClick={() => setConfirmDelete(undefined)}>
                    Keep it
                  </button>
                </div>
              ) : (
                <div className="address-actions">
                  {!a.isDefault && (
                    <button
                      type="button"
                      className="link"
                      disabled={Boolean(busy)}
                      onClick={() => run(a.id, () => api.updateAddress(a.id, { isDefault: true }))}
                    >
                      Make default
                    </button>
                  )}
                  <button
                    type="button"
                    className="link"
                    aria-label={`Edit ${a.line1}`}
                    onClick={() => setEditing(a.id)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="link danger-link"
                    aria-label={`Delete ${a.line1}`}
                    onClick={() => setConfirmDelete(a.id)}
                  >
                    Delete
                  </button>
                </div>
              )}
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

const EMPTY: AddressInput = { line1: '', line2: '', city: '', region: '', postalCode: '', country: 'US' };

/** A new or changed address, checked as typed with checkout's rules; the service's own errors go by the field. */
function AddressForm({
  title,
  initial,
  onSave,
  onCancel,
}: {
  title: string;
  initial: AddressInput;
  onSave: (address: AddressInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [a, setA] = useState<AddressInput>({ ...initial, line2: initial.line2 ?? '' });
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [serverFields, setServerFields] = useState<Record<string, string>>({});

  const problems = addressProblems({ ...a, line2: a.line2 });
  const err = (key: keyof AddressInput) => (touched ? problems[`address.${key}`] : undefined) ?? serverFields[key];

  function set(key: keyof AddressInput, value: string | boolean) {
    setA({ ...a, [key]: value });
    setServerFields(({ [key]: _, ...rest }) => rest);
  }

  // Offer the stored country even if it isn't one of the listed ones.
  const countries = COUNTRIES.some((c) => c.code === a.country)
    ? COUNTRIES
    : [...COUNTRIES, { code: a.country, name: a.country }];

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (Object.keys(problems).length > 0) return;
    setBusy(true);
    setError(undefined);
    try {
      await onSave({
        line1: a.line1.trim(),
        line2: a.line2?.trim() || null,
        city: a.city.trim(),
        region: a.region.trim(),
        postalCode: a.postalCode.trim(),
        country: a.country,
        isDefault: Boolean(a.isDefault),
      });
    } catch (e) {
      setError(message(e));
      if (e instanceof AuthRequestError) setServerFields(e.fields);
    } finally {
      setBusy(false);
    }
  }

  const id = (name: string) => `addr-${name}`;
  return (
    <form className="profile-form address-form" onSubmit={submit} noValidate aria-label={title}>
      <h4>{title}</h4>
      <Field id={id('line1')} label="Address" error={err('line1')}>
        <input
          {...inputProps(id('line1'), err('line1'))}
          autoComplete="address-line1"
          maxLength={200}
          value={a.line1}
          onChange={(e) => set('line1', e.target.value)}
        />
      </Field>
      <Field id={id('line2')} label="Apartment, suite, etc. (optional)" error={err('line2')}>
        <input
          {...inputProps(id('line2'), err('line2'))}
          autoComplete="address-line2"
          maxLength={200}
          value={a.line2 ?? ''}
          onChange={(e) => set('line2', e.target.value)}
        />
      </Field>
      <div className="field-row">
        <Field id={id('city')} label="City" error={err('city')}>
          <input
            {...inputProps(id('city'), err('city'))}
            autoComplete="address-level2"
            maxLength={100}
            value={a.city}
            onChange={(e) => set('city', e.target.value)}
          />
        </Field>
        <Field id={id('region')} label="State / province" error={err('region')}>
          <input
            {...inputProps(id('region'), err('region'))}
            autoComplete="address-level1"
            maxLength={100}
            value={a.region}
            onChange={(e) => set('region', e.target.value)}
          />
        </Field>
      </div>
      <div className="field-row">
        <Field id={id('postal')} label="Postal code" error={err('postalCode')}>
          <input
            {...inputProps(id('postal'), err('postalCode'))}
            autoComplete="postal-code"
            maxLength={20}
            value={a.postalCode}
            onChange={(e) => set('postalCode', e.target.value)}
          />
        </Field>
        <Field id={id('country')} label="Country" error={err('country')}>
          <select
            {...inputProps(id('country'), err('country'))}
            autoComplete="country"
            value={a.country}
            onChange={(e) => set('country', e.target.value)}
          >
            {countries.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={Boolean(a.isDefault)} onChange={(e) => set('isDefault', e.target.checked)} />
        Use as my default address
      </label>
      {error && (
        <p className="status error" role="alert">
          {error}
        </p>
      )}
      <div className="step-actions">
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save address'}
        </button>
      </div>
    </form>
  );
}
