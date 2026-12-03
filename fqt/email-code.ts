// npm run fqt:email-code -- <email>: prints the newest email-verification
// code Auth "sent" to that address. No real email is sent in this release:
// Auth writes each email to its log instead, and shows the code there only
// while the FQT settings are on (npm run fqt:prepare). Used by the FQT plan's
// profile steps, where a tester types the code into the profile page.

import { latestAuthEmail } from './lib/mail.ts';

const email = process.argv[2];
if (!email) {
  console.error('usage: npm run fqt:email-code -- <email address>');
  process.exit(2);
}

const mail = await latestAuthEmail(email, 'EMAIL_VERIFICATION');
if (!mail) {
  console.error(`No verification email to ${email} in Auth's log. Check the address, or click "Send code" first.`);
  process.exit(1);
}
if (mail.data.token === '[redacted]') {
  console.error('Auth is hiding codes (its normal setting). Run `npm run fqt:prepare`, click "Send code" again, then rerun this.');
  process.exit(1);
}
console.log(`Verification code for ${email} (sent ${mail.at}):\n\n${mail.data.token}`);
