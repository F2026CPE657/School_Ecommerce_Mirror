import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

import { AuthRequestError, passwordRules } from './auth-api.ts';
import type { AuthApi, Session, User } from './auth-api.ts';

// The sign-in and create-account pages (FR-1.1 register, FR-1.7 login).
// Each form submits to the Auth Service through `api` and shows the server's
// field errors beside the field they belong to.

type Submit =
  { status: 'idle' } | { status: 'busy' } | { status: 'error'; message: string; fields: Record<string, string> };

function failed(err: unknown): Submit {
  if (err instanceof AuthRequestError) return { status: 'error', message: err.message, fields: err.fields };
  return { status: 'error', message: err instanceof Error ? err.message : String(err), fields: {} };
}

export function LoginPage({
  api,
  initialEmail = '',
  notice,
  onSignedIn,
  onRegister,
}: {
  api: AuthApi;
  initialEmail?: string;
  /** A message shown above the form, e.g. after creating an account. */
  notice?: string;
  onSignedIn: (session: Session) => void;
  onRegister: () => void;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [submit, setSubmit] = useState<Submit>({ status: 'idle' });

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmit({ status: 'busy' });
    try {
      onSignedIn(await api.login({ email: email.trim(), password }));
    } catch (err) {
      setSubmit(failed(err));
      setPassword('');
    }
  }

  const fields = submit.status === 'error' ? submit.fields : {};
  return (
    <AuthCard title="Sign in">
      {notice && submit.status !== 'error' && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <form className="auth-form" onSubmit={onSubmit} noValidate>
        <Field id="login-email" label="Email" error={fields.email}>
          <input
            {...inputProps('login-email', fields.email)}
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field id="login-password" label="Password" error={fields.password}>
          <input
            {...inputProps('login-password', fields.password)}
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <FormError submit={submit} />
        <button type="submit" disabled={submit.status === 'busy' || !email.trim() || !password}>
          {submit.status === 'busy' ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <p className="auth-switch">
        New to FreshCart?{' '}
        <button type="button" className="link" onClick={onRegister}>
          Create an account
        </button>
      </p>
    </AuthCard>
  );
}

export function RegisterPage({
  api,
  initialEmail = '',
  onRegistered,
  onSignIn,
}: {
  api: AuthApi;
  /** Pre-filled, e.g. a guest's order email (FR-3.8). */
  initialEmail?: string;
  onRegistered: (user: User) => void;
  onSignIn: () => void;
}) {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submit, setSubmit] = useState<Submit>({ status: 'idle' });

  const rules = passwordRules(password, email, displayName);
  const passwordOk = rules.every((r) => r.ok);
  const mismatch = confirm.length > 0 && confirm !== password;
  const ready = displayName.trim() && email.trim() && passwordOk && confirm === password;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setSubmit({ status: 'busy' });
    try {
      onRegistered(await api.register({ displayName: displayName.trim(), email: email.trim(), password }));
    } catch (err) {
      setSubmit(failed(err));
    }
  }

  const fields = submit.status === 'error' ? submit.fields : {};
  return (
    <AuthCard title="Create your account">
      <form className="auth-form" onSubmit={onSubmit} noValidate>
        <Field id="register-name" label="Name" error={fields.displayName}>
          <input
            {...inputProps('register-name', fields.displayName)}
            type="text"
            autoComplete="name"
            maxLength={100}
            required
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </Field>
        <Field id="register-email" label="Email" error={fields.email}>
          <input
            {...inputProps('register-email', fields.email)}
            type="email"
            autoComplete="email"
            maxLength={254}
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field id="register-password" label="Password" error={fields.password}>
          <input
            {...inputProps('register-password', fields.password, 'password-rules')}
            type="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <ul id="password-rules" className="rules" aria-label="Password requirements">
          {rules.map((rule) => (
            <li key={rule.label} className={rule.ok ? 'ok' : undefined}>
              <span aria-hidden="true">{rule.ok ? '✓' : '○'}</span> {rule.label}
              <span className="visually-hidden">{rule.ok ? ' (met)' : ' (not met)'}</span>
            </li>
          ))}
        </ul>
        <Field id="register-confirm" label="Confirm password" error={mismatch ? "Passwords don't match" : undefined}>
          <input
            {...inputProps('register-confirm', mismatch ? "Passwords don't match" : undefined)}
            type="password"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </Field>
        <FormError submit={submit} />
        <button type="submit" disabled={submit.status === 'busy' || !ready}>
          {submit.status === 'busy' ? 'Creating account…' : 'Create account'}
        </button>
      </form>
      <p className="auth-switch">
        Already have an account?{' '}
        <button type="button" className="link" onClick={onSignIn}>
          Sign in
        </button>
      </p>
    </AuthCard>
  );
}

function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="auth-card">
      <h2>{title}</h2>
      {children}
    </main>
  );
}

/** A labelled input with the server's error for it, if any. */
export function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className={error ? 'field invalid' : 'field'}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {children}
      {error && (
        <span className="field-error" id={`${id}-error`}>
          {error}
        </span>
      )}
    </div>
  );
}

/** Props tying an input to its Field: id, and the error as its description. */
export function inputProps(id: string, error: string | undefined, describedBy?: string) {
  const ids = [error ? `${id}-error` : undefined, describedBy].filter(Boolean).join(' ');
  return { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': ids || undefined };
}

function FormError({ submit }: { submit: Submit }) {
  if (submit.status !== 'error') return null;
  return (
    <p className="status error" role="alert">
      {submit.message}
    </p>
  );
}
