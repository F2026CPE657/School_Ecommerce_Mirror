// npm run keys:generate -- creates this machine's JWT signing key pair for
// local development and writes it to the two .env files that need it:
//   services/auth/.env   read by `npm run dev:auth`
//   .devcontainer/.env   read by docker compose for `npm run integrate`
// Both are git-ignored. Each developer generates their own pair; dev keys
// never need to match across machines, so never share or commit them.
//
// Safe to re-run: a file that already has keys is left alone. To replace
// them, delete the JWT_* lines from both files and run this again (anyone
// holding tokens signed with the old key will have to log in again).

import { generateKeyPairSync } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const targets = ['services/auth/.env', '.devcontainer/.env'];

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

// One line per key, newlines escaped, quoted: the form both dotenv and docker
// compose read back as the original multi-line PEM.
const lines = `JWT_PRIVATE_KEY=${JSON.stringify(privateKey)}\nJWT_PUBLIC_KEY=${JSON.stringify(publicKey)}\n`;

for (const target of targets) {
  const path = root + target;
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : '';
  if (/^JWT_(PRIVATE|PUBLIC)_KEY=/m.test(existing)) {
    console.log(`${target}: already has JWT keys, left unchanged`);
    continue;
  }
  const separator = existing && !existing.endsWith('\n') ? '\n' : '';
  appendFileSync(path, separator + lines);
  console.log(`${target}: added JWT_PRIVATE_KEY and JWT_PUBLIC_KEY`);
}
