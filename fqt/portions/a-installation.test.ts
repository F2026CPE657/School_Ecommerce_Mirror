import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { FQT_DIR, SERVICES } from '../lib/config.ts';
import { note } from '../lib/evidence.ts';
import { api, expectStatus } from '../lib/http.ts';
import { currentEnv, kubectl, psqlValue, scale, secret, setEnv } from '../lib/kube.ts';

// Portion A: Installation and Startup (FQT plan Appendix A). The release
// installs from its package, starts healthy and secured, and is configured only
// through environment variables.

const REPO = join(FQT_DIR, '..');

interface ServiceHealth {
  service: string;
  live: boolean;
  ready: boolean;
}

async function healthOf(): Promise<Record<string, ServiceHealth>> {
  const res = await api<{ services: ServiceHealth[] }>('GET', '/health/services');
  return Object.fromEntries(res.body.services.map((s) => [s.service, s]));
}

/** Pieces of each deployed secret, long enough to be unique, to search for. */
function secretNeedles(): Record<string, string> {
  const middle = (s: string) => s.replace(/-----[^-]+-----|\s/g, '').slice(40, 80);
  const needles: Record<string, string> = {
    'JWT private key': middle(secret('auth-signing-key', 'JWT_PRIVATE_KEY')),
    'internal API key': secret('service-keys', 'INTERNAL_API_KEY'),
    'database password': secret('database-credentials', 'PGPASSWORD'),
  };
  const tlsKey = join(REPO, '.devcontainer', 'certs', 'gateway-key.pem');
  if (existsSync(tlsKey)) needles['TLS private key'] = middle(readFileSync(tlsKey, 'utf8'));
  return needles;
}

describe('Portion A: Installation and Startup', () => {
  it('A-1  installation: every pod ready, secrets generated, migrations applied', () => {
    const pods = JSON.parse(kubectl(['get', 'pods', '-o', 'json'])) as {
      items: { metadata: { name: string; deletionTimestamp?: string }; status: { containerStatuses?: { ready: boolean }[] } }[];
    };
    const running = pods.items.filter((p) => !p.metadata.deletionTimestamp);
    for (const app of ['gateway', 'web', ...SERVICES, 'postgres']) {
      const pod = running.find((p) => p.metadata.name.startsWith(`${app}-`));
      expect(pod, `${app} pod`).toBeDefined();
      expect(pod!.status.containerStatuses?.every((c) => c.ready), `${app} ready`).toBe(true);
    }
    for (const name of ['database-credentials', 'service-keys', 'auth-signing-key']) {
      expect(kubectl(['get', 'secret', name, '-o', 'name']).trim()).toBe(`secret/${name}`);
    }
    for (const schema of ['auth', 'search', 'cart', 'checkout']) {
      expect(Number(psqlValue(`SELECT count(*) FROM ${schema}.schema_migrations;`)), `${schema} migrations`).toBeGreaterThan(0);
    }
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
    let tag = '(no tag on this commit)';
    try {
      tag = execFileSync('git', ['describe', '--tags', '--exact-match'], { cwd: REPO, encoding: 'utf8', stdio: 'pipe' }).trim();
    } catch {
      // Recorded as untagged; the presenter checks the release tag (FQT plan
      // step 8.1).
    }
    note(`release: ${tag} at commit ${commit}`);
  });

  it('A-2  GET /health/services → all four services live and ready', async () => {
    const res = await api('GET', '/health/services');
    expectStatus(res, 200);
    expect(res.body.status).toBe('ok');
    for (const s of Object.values(await healthOf())) expect(s, s.service).toMatchObject({ live: true, ready: true });
    expect((await api('GET', '/health')).body).toBe('ok');
    expect((await api('GET', '/ready')).body).toBe('up');
  });

  it('A-3  cart scaled to 0 → cart reported down, others still healthy', async () => {
    scale('cart', 0);
    const health = await healthOf();
    expect(health.cart!.live).toBe(false);
    for (const name of ['auth', 'product-search', 'checkout']) expect(health[name], name).toMatchObject({ live: true, ready: true });
  });

  it('A-4  cart scaled back to 1 → cart reported healthy again', async () => {
    scale('cart', 1);
    // The gateway checks on every call; give the new pod's readiness a moment.
    for (let i = 0; i < 20 && !(await healthOf()).cart!.ready; i++) await new Promise((r) => setTimeout(r, 500));
    expect((await healthOf()).cart).toMatchObject({ live: true, ready: true });
  });

  it('A-5  repository history → no private key, internal key, TLS key, or database password', () => {
    for (const [what, needle] of Object.entries(secretNeedles())) {
      const hits = execFileSync('git', ['log', '--all', '--format=%H', `-S${needle}`], { cwd: REPO, encoding: 'utf8' }).trim();
      expect(hits, `${what} found in commits`).toBe('');
    }
  });

  it('A-6  built images → no secrets; deployments take them from Kubernetes Secrets', () => {
    const needles = secretNeedles();
    const patterns = Object.values(needles).flatMap((n) => ['-e', n]);
    for (const image of ['gateway', 'web', ...SERVICES]) {
      let found = '';
      try {
        found = execFileSync('docker', ['run', '--rm', '--entrypoint', 'grep', `ecommerce/${image}:kind`, '-rlF', ...patterns, '/app'], {
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (err) {
        // grep exits 1 when nothing matches.
        if ((err as { status?: number }).status !== 1) throw err;
      }
      expect(found.trim(), `files in image ${image} containing a secret`).toBe('');
    }
    const manifests = kubectl(['get', 'deployments', '-o', 'json']);
    for (const needle of Object.values(needles)) expect(manifests.includes(needle)).toBe(false);
  });

  it('A-7  database URL and a setting changed with kubectl set env → services run on the new values', async () => {
    const before = currentEnv('cart').CART_DB_URL!;
    const fqdn = before.replace('$(PGHOST)', 'postgres.ecommerce.svc.cluster.local');
    try {
      setEnv('cart', { CART_DB_URL: fqdn });
      setEnv('auth', { LOCKOUT_SECONDS: '600' });
      expect(currentEnv('cart').CART_DB_URL).toBe(fqdn);
      expect(currentEnv('auth').LOCKOUT_SECONDS).toBe('600');
      for (const s of Object.values(await healthOf())) expect(s, s.service).toMatchObject({ live: true, ready: true });
      // The cart service answers using its new connection.
      expectStatus(await api('GET', '/cart'), 200);
    } finally {
      setEnv('cart', { CART_DB_URL: before });
      setEnv('auth', { LOCKOUT_SECONDS: null });
    }
  });

});
