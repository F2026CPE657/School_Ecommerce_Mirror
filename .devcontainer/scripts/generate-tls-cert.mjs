// npm run certs:generate -- creates this machine's self-signed development TLS
// certificate for the API Gateway (SRS §3.1.4, SDD §4.5.1), the way
// keys:generate creates the JWT keys:
//
//   .devcontainer/certs/gateway-cert.pem   certificate (CN=localhost; SANs
//                                          localhost, gateway, 127.0.0.1, ::1)
//   .devcontainer/certs/gateway-key.pem    its private key
//   services/gateway/.env                  TLS_CERT_PATH / TLS_KEY_PATH, so
//                                          `npm run dev` serves https
//
// The certs folder is git-ignored (the script writes its own .gitignore) and
// excluded from Docker builds (.dockerignore excludes .devcontainer). Each
// developer generates their own; never commit or share it. Browsers and curl
// will not trust it: use `curl --cacert .devcontainer/certs/gateway-cert.pem`
// (or -k), or NODE_EXTRA_CA_CERTS for Node clients.
//
// Safe to re-run: an existing certificate is kept unless you pass --force
// (npm run certs:generate -- --force), and TLS_* lines already set in
// services/gateway/.env are left alone. To go back to plain HTTP in
// development, delete the TLS_* lines from services/gateway/.env.
//
// Needs the openssl CLI (present in the dev container and Git for Windows).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const CERT_DIR = '.devcontainer/certs';
const CERT = `${CERT_DIR}/gateway-cert.pem`;
const KEY = `${CERT_DIR}/gateway-key.pem`;
const ENV_FILE = 'services/gateway/.env';
const DAYS = 365;
const force = process.argv.includes('--force');

mkdirSync(root + CERT_DIR, { recursive: true });
writeFileSync(`${root}${CERT_DIR}/.gitignore`, '# Local development certificates: never commit.\n*\n');

if (existsSync(root + CERT) && existsSync(root + KEY) && !force) {
  console.log(`${CERT}: already exists, left unchanged (pass --force to replace it)`);
} else {
  const result = spawnSync(
    'openssl',
    [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256',
      '-days', String(DAYS),
      '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost,DNS:gateway,IP:127.0.0.1,IP:::1',
      '-keyout', root + KEY,
      '-out', root + CERT,
    ],
    { encoding: 'utf8' },
  );
  if (result.error || result.status !== 0) {
    console.error(`error: openssl failed: ${result.error?.message ?? result.stderr}`);
    console.error('Install the openssl CLI (it ships with the dev container and Git for Windows) and re-run.');
    process.exit(1);
  }
  console.log(`${CERT}, ${KEY}: created (self-signed, valid ${DAYS} days)`);
}

// Paths relative to services/gateway, where `npm run dev` runs the gateway.
const settings = {
  TLS_CERT_PATH: `../../${CERT}`,
  TLS_KEY_PATH: `../../${KEY}`,
};
let env = existsSync(root + ENV_FILE) ? readFileSync(root + ENV_FILE, 'utf8') : '';
const added = [];
for (const [name, value] of Object.entries(settings)) {
  if (new RegExp(`^${name}=\\S`, 'm').test(env)) continue;
  const line = `${name}=${value}`;
  const empty = new RegExp(`^${name}=.*$`, 'm');
  env = empty.test(env) ? env.replace(empty, line) : env + (env && !env.endsWith('\n') ? '\n' : '') + line + '\n';
  added.push(name);
}
if (added.length > 0) {
  writeFileSync(root + ENV_FILE, env);
  console.log(`${ENV_FILE}: added ${added.join(', ')} (npm run dev now serves https://localhost:3000)`);
} else {
  console.log(`${ENV_FILE}: TLS_CERT_PATH/TLS_KEY_PATH already set, left unchanged`);
}
