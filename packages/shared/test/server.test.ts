import https from 'node:https';

import express from 'express';
import { describe, expect, it } from 'vitest';

import { TLS_MIN_VERSION, createServer } from '../src/server.ts';

// Shared server creation. No SRS functional requirement (shared startup code,
// SRS §3.6.4); the https case backs SRS §3.1.4 (TLS 1.2+), whose handshake
// behaviour is tested end to end with a generated certificate in
// services/gateway/test/tls.test.ts (STP TC-SEC-003). Not an STP v1.1 test
// case.
describe('createServer', () => {
  it('creates a plain http server when no TLS options are given', () => {
    expect(createServer(express())).not.toBeInstanceOf(https.Server);
  });

  it('builds a TLS context from the given certificate and key (rejecting unusable PEM)', () => {
    expect(() => createServer(express(), { cert: 'not a cert', key: 'not a key' })).toThrow();
  });

  it('accepts TLS 1.2 and above only', () => {
    expect(TLS_MIN_VERSION).toBe('TLSv1.2');
  });
});
