import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createServer } from '@ecommerce/shared';

import { createApp } from '../src/app.ts';
import { DEFAULT_RATE_LIMIT, rateLimitFromEnv, tlsFromEnv } from '../src/config.ts';

// Gateway TLS termination and configuration (SDD §4.5.1). Covers STP v1.1
// §13.6 (TC-SEC-003) and §13.12 (TC-PORT-002, partial); see docs/stp.md. The
// test certificate is generated with the openssl CLI, as
// `npm run certs:generate` does.

let dir: string;
let certPath: string;
let keyPath: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'gateway-tls-'));
  certPath = join(dir, 'cert.pem');
  keyPath = join(dir, 'key.pem');
  const result = spawnSync(
    'openssl',
    [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-keyout', keyPath, '-out', certPath,
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(`these tests need the openssl CLI on PATH: ${result.error?.message ?? result.stderr}`);
  }
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Starts the gateway (TLS from TLS_CERT_PATH/TLS_KEY_PATH) on a free port. */
async function startTlsGateway(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer(createApp(), tlsFromEnv({ TLS_CERT_PATH: certPath, TLS_KEY_PATH: keyPath }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

type Outcome = { ok: true; protocol: string | null } | { ok: false; code: string };

/** A TLS handshake pinned to `version`; SECLEVEL=0 so the client itself is willing to speak old versions. */
function handshake(port: number, version: tls.SecureVersion): Promise<Outcome> {
  return new Promise((resolve) => {
    const socket = tls.connect(
      {
        port,
        host: '127.0.0.1',
        servername: 'localhost',
        ca: readFileSync(certPath),
        minVersion: version,
        maxVersion: version,
        ciphers: 'DEFAULT@SECLEVEL=0',
      },
      () => {
        resolve({ ok: true, protocol: socket.getProtocol() });
        socket.end();
      },
    );
    socket.on('error', (err: NodeJS.ErrnoException) => resolve({ ok: false, code: err.code ?? err.message }));
  });
}

// STP TC-SEC-003 (SRS §3.6.3): Verify all client traffic uses HTTPS with TLS
// 1.2 or higher and that plaintext connections are rejected.
describe('TLS termination', () => {
  let gateway: Awaited<ReturnType<typeof startTlsGateway>>;
  beforeAll(async () => {
    gateway = await startTlsGateway();
  });
  afterAll(async () => {
    await gateway.close();
  });

  it.each(['TLSv1', 'TLSv1.1'] as const)('rejects a %s handshake with a protocol-version alert', async (version) => {
    expect(await handshake(gateway.port, version)).toEqual({
      ok: false,
      code: 'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION',
    });
  });

  it.each(['TLSv1.2', 'TLSv1.3'] as const)('accepts a %s handshake', async (version) => {
    expect(await handshake(gateway.port, version)).toEqual({ ok: true, protocol: version });
  });

  it('serves the gateway over https', async () => {
    const res = await fetchHttps(gateway.port, '/health');

    expect(res).toEqual({ status: 200, body: 'ok' });
  });

  it('rejects a plaintext HTTP request on the TLS port', async () => {
    const outcome = await new Promise<string>((resolve) => {
      http
        .get({ port: gateway.port, host: '127.0.0.1', path: '/health' }, (res) => resolve(`status ${res.statusCode}`))
        .on('error', (err: NodeJS.ErrnoException) => resolve(`error ${err.code}`));
    });

    expect(outcome).toBe('error ECONNRESET');
  });
});

function fetchHttps(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ port, host: '127.0.0.1', servername: 'localhost', ca: readFileSync(certPath) }, () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
    });
    let raw = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => (raw += chunk));
    socket.on('end', () => {
      const [head, body = ''] = raw.split('\r\n\r\n');
      resolve({ status: Number((head ?? '').split(' ')[1]), body });
    });
    socket.on('error', reject);
  });
}

// STP TC-PORT-002 (SRS §3.5, §3.6.5): Verify all environment-specific
// configuration (connection strings, keys, credentials, ports) is supplied
// through environment variables. (partial: the gateway's TLS certificate and
// rate limit)
describe('tlsFromEnv', () => {
  it('returns undefined (plain HTTP, development only) when neither path is set', () => {
    expect(tlsFromEnv({})).toBeUndefined();
    expect(tlsFromEnv({ TLS_CERT_PATH: '', TLS_KEY_PATH: ' ' })).toBeUndefined();
  });

  it('reads both PEM files', () => {
    const result = tlsFromEnv({ TLS_CERT_PATH: certPath, TLS_KEY_PATH: keyPath });

    expect(String(result?.cert)).toContain('BEGIN CERTIFICATE');
    expect(String(result?.key)).toContain('PRIVATE KEY');
  });

  it('refuses to start with only one of the two set', () => {
    expect(() => tlsFromEnv({ TLS_CERT_PATH: certPath })).toThrow(/TLS_CERT_PATH and TLS_KEY_PATH/);
    expect(() => tlsFromEnv({ TLS_KEY_PATH: keyPath })).toThrow(/TLS_CERT_PATH and TLS_KEY_PATH/);
  });

  it('refuses to start when a file cannot be read', () => {
    const missing = join(dir, 'missing.pem');
    expect(() => tlsFromEnv({ TLS_CERT_PATH: missing, TLS_KEY_PATH: keyPath })).toThrow();
  });

  it('refuses a file that is not a PEM key pair when the server starts', () => {
    const junk = join(dir, 'junk.pem');
    writeFileSync(junk, 'not a certificate');
    expect(() => createServer(createApp(), tlsFromEnv({ TLS_CERT_PATH: junk, TLS_KEY_PATH: junk }))).toThrow();
  });
});

describe('rateLimitFromEnv', () => {
  it('defaults to 100 requests per 60000 ms', () => {
    expect(rateLimitFromEnv({})).toEqual({ max: 100, windowMs: 60_000 });
    expect(DEFAULT_RATE_LIMIT).toEqual({ max: 100, windowMs: 60_000 });
  });

  it('reads RATE_LIMIT_MAX and RATE_LIMIT_WINDOW_MS', () => {
    expect(rateLimitFromEnv({ RATE_LIMIT_MAX: '5', RATE_LIMIT_WINDOW_MS: '1000' })).toEqual({ max: 5, windowMs: 1000 });
  });

  it.each(['0', '-1', '1.5', 'abc'])('rejects %s', (value) => {
    expect(() => rateLimitFromEnv({ RATE_LIMIT_MAX: value })).toThrow(/RATE_LIMIT_MAX must be a positive integer/);
    expect(() => rateLimitFromEnv({ RATE_LIMIT_WINDOW_MS: value })).toThrow(/RATE_LIMIT_WINDOW_MS/);
  });
});
