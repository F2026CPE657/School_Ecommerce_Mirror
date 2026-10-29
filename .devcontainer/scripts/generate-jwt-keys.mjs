// npm run keys:generate -- creates this machine's local development secrets
// and writes them to the git-ignored .env files that need them (SDD v1.2
// §2.3, §4.5.2):
//   JWT_PRIVATE_KEY   the Auth Service's RS256 signing key (Auth only)
//   JWT_PUBLIC_KEY    its public half, for every service that verifies tokens
//   INTERNAL_API_KEY  the shared X-Internal-Key for /internal/* routes
//
//   .devcontainer/.env               read by docker compose (npm run integrate)
//   services/auth/.env               npm run dev:auth      (all three)
//   services/cart/.env               npm run dev:cart      (public key, internal key)
//   services/checkout/.env           npm run dev:checkout  (public key, internal key)
//   services/product-search/.env     npm run dev:search    (internal key)
//
// Every file is git-ignored. Each developer generates their own values; dev
// secrets never need to match across machines, so never share or commit them.
// .devcontainer/.env is the source of truth: values already there are reused
// for the service files, so all of them agree.
//
// Safe to re-run: a variable that already has a value in a file is left
// alone (an empty one, as copied from .devcontainer/.env.example, is filled
// in). To replace a secret, delete its lines from every file and run this
// again (anyone holding tokens signed with an old key will have to log in
// again).
//
// The database password (POSTGRES_PASSWORD) is not generated: it must match
// the one the postgres volume was initialized with, so set it yourself in
// .devcontainer/.env (see .devcontainer/.env.example).

import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const SOURCE = '.devcontainer/.env';

/** Which variables each file gets. */
const TARGETS = {
  [SOURCE]: ['JWT_PRIVATE_KEY', 'JWT_PUBLIC_KEY', 'INTERNAL_API_KEY'],
  'services/auth/.env': ['JWT_PRIVATE_KEY', 'JWT_PUBLIC_KEY', 'INTERNAL_API_KEY'],
  'services/cart/.env': ['JWT_PUBLIC_KEY', 'INTERNAL_API_KEY'],
  'services/checkout/.env': ['JWT_PUBLIC_KEY', 'INTERNAL_API_KEY'],
  'services/product-search/.env': ['INTERNAL_API_KEY'],
};

const read = (target) => (existsSync(root + target) ? readFileSync(root + target, 'utf8') : '');

/** The raw (still quoted/escaped) value of `name` in `text`, or undefined if unset or empty. */
function valueOf(text, name) {
  const match = new RegExp(`^${name}=(.*)$`, 'm').exec(text);
  const value = match?.[1]?.trim();
  return value && value !== '""' && value !== "''" ? value : undefined;
}

// Reuse what .devcontainer/.env already has; generate only what's missing.
const source = read(SOURCE);
const values = {
  JWT_PRIVATE_KEY: valueOf(source, 'JWT_PRIVATE_KEY'),
  JWT_PUBLIC_KEY: valueOf(source, 'JWT_PUBLIC_KEY'),
  INTERNAL_API_KEY: valueOf(source, 'INTERNAL_API_KEY'),
};
if (!values.JWT_PRIVATE_KEY || !values.JWT_PUBLIC_KEY) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  // One line per key, newlines escaped, quoted: the form both dotenv and
  // docker compose read back as the original multi-line PEM.
  values.JWT_PRIVATE_KEY = JSON.stringify(privateKey);
  values.JWT_PUBLIC_KEY = JSON.stringify(publicKey);
}
values.INTERNAL_API_KEY ??= randomBytes(32).toString('hex');

for (const [target, names] of Object.entries(TARGETS)) {
  let text = read(target);
  const added = [];
  for (const name of names) {
    const existing = valueOf(text, name);
    if (existing) {
      if (existing !== values[name]) {
        console.warn(`warning: ${target}: ${name} differs from ${SOURCE}'s; delete the line and re-run to sync it`);
      }
      continue;
    }
    const line = `${name}=${values[name]}`;
    const empty = new RegExp(`^${name}=.*$`, 'm');
    if (empty.test(text)) {
      text = text.replace(empty, () => line);
    } else {
      text += (text && !text.endsWith('\n') ? '\n' : '') + line + '\n';
    }
    added.push(name);
  }
  if (added.length === 0) {
    console.log(`${target}: already set, left unchanged`);
    continue;
  }
  writeFileSync(root + target, text);
  console.log(`${target}: added ${added.join(', ')}`);
}

if (!valueOf(read(SOURCE), 'POSTGRES_PASSWORD')) {
  console.warn(
    `warning: ${SOURCE} has no POSTGRES_USER/POSTGRES_PASSWORD/POSTGRES_DB. ` +
      'Copy them from .devcontainer/.env.example and set a password (see README.md).',
  );
}
