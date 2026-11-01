// The Auth Service's port to the Notification Component (Auth Service ICD
// v1.2 §4.4, docs/icd/auth-service.md; SDD v1.2 §4.5.4).
// FR-1.5: email-verification message on registration.
// FR-1.17: password-reset link to the registered address.

export interface NotificationPayload {
  to: string;
  template: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET';
  data: { displayName: string; token: string; expiresAt: string };
}

/** Sends transactional email. Retrying failed deliveries is its job, not ours. */
export interface Notifier {
  send(payload: NotificationPayload): void | Promise<void>;
}

/**
 * TODO:
 * Stand-in until the real Notification Component exists: logs the email that
 * would be sent. Outside production it includes the token, so a developer can
 * complete verification and password resets by hand.
 */
export const consoleNotifier: Notifier = {
  send(payload) {
    const shown = process.env.NODE_ENV === 'production' ? { ...payload, data: { ...payload.data, token: '[redacted]' } } : payload;
    console.log('auth: notification:', JSON.stringify(shown));
  },
};

/** Fire-and-forget: a notifier failure is logged and never fails the request. */
export function notify(notifier: Notifier, payload: NotificationPayload): void {
  const logFailure = (err: unknown) =>
    console.error(`auth: failed to hand ${payload.template} email to the notifier:`, err);
  try {
    Promise.resolve(notifier.send(payload)).catch(logFailure);
  } catch (err) {
    logFailure(err);
  }
}
