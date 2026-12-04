import { logs } from './kube.ts';

// The release's email stubs log what they would send (fqt/README.md, "How Some
// Steps Work"): Auth logs "auth: notification: {json}" (EMAIL_VERIFICATION,
// PASSWORD_RESET; the token is shown only while Auth runs with
// NODE_ENV=development), and Checkout logs "[email] <TEMPLATE> for order <id>
// -> <to> (<total> <currency>)".

export interface AuthEmail {
  at: string;
  to: string;
  template: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET';
  data: { displayName: string; token: string; expiresAt: string };
}

export interface OrderEmail {
  at: string;
  template: 'ORDER_CONFIRMATION' | 'ORDER_STATUS_CHANGED';
  orderId: string;
  to: string;
}

/** Every email Auth has logged, oldest first. */
export function authEmails(): AuthEmail[] {
  const out: AuthEmail[] = [];
  for (const line of logs('auth').split('\n')) {
    const m = /^(\S+) auth: notification: (\{.*\})\s*$/.exec(line);
    if (m) out.push({ at: m[1]!, ...(JSON.parse(m[2]!) as Omit<AuthEmail, 'at'>) });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** Every email Checkout has logged, oldest first. */
export function orderEmails(): OrderEmail[] {
  const out: OrderEmail[] = [];
  for (const line of logs('checkout').split('\n')) {
    const m = /^(\S+) \[email\] (\S+) for order (\S+) -> (\S+) /.exec(line);
    if (m) out.push({ at: m[1]!, template: m[2] as OrderEmail['template'], orderId: m[3]!, to: m[4]! });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * The newest email of this template to this address, waiting briefly for it:
 * emails are sent after the response and reach the log a moment later.
 */
export async function latestAuthEmail(to: string, template: AuthEmail['template']): Promise<AuthEmail | undefined> {
  for (let i = 0; i < 20; i++) {
    const found = authEmails()
      .filter((e) => e.to.toLowerCase() === to.toLowerCase() && e.template === template)
      .at(-1);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return undefined;
}

/** The token from the newest email of this template to this address; throws if there is none. */
export async function emailedToken(to: string, template: AuthEmail['template']): Promise<string> {
  const email = await latestAuthEmail(to, template);
  if (!email) throw new Error(`no ${template} email to ${to} in Auth's log`);
  if (email.data.token === '[redacted]') {
    throw new Error('Auth hides one-time tokens in production; the run-wide settings set NODE_ENV=development on Auth');
  }
  return email.data.token;
}

/** Order emails to `to`, or about `orderId`, waiting briefly for at least `atLeast` of them. */
export async function waitForOrderEmails(
  match: { to?: string; orderId?: string; template?: OrderEmail['template'] },
  atLeast = 1,
): Promise<OrderEmail[]> {
  let found: OrderEmail[] = [];
  for (let i = 0; i < 20; i++) {
    found = orderEmails().filter(
      (e) =>
        (!match.to || e.to.toLowerCase() === match.to.toLowerCase()) &&
        (!match.orderId || e.orderId === match.orderId) &&
        (!match.template || e.template === match.template),
    );
    if (found.length >= atLeast) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return found;
}
