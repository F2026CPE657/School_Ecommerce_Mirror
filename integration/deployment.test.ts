import { beforeAll, describe, expect, it } from 'vitest';

// Smoke tests against the running dev deployment, through the gateway. Covers
// STP v1.1 §13.5 (TC-INT-006 and TC-INT-007, both partial); see docs/stp.md.

// Where the deployed gateway is. The default works from the dev container
// while `npm run integrate` is up; CI or Kubernetes can point this elsewhere.
const GATEWAY_URL = process.env.GATEWAY_URL ?? 'http://gateway:3000';

/** The parts of GET /health/services' response these tests look at. */
interface HealthServicesBody {
  status: 'ok' | 'degraded';
  services: { service: string; live: boolean; ready: boolean; error?: string }[];
}

function get(path: string): Promise<Response> {
  return fetch(`${GATEWAY_URL}${path}`, { signal: AbortSignal.timeout(10_000) });
}

beforeAll(async () => {
  try {
    await get('/health');
  } catch {
    throw new Error(
      `Can't reach the gateway at ${GATEWAY_URL}. Start the dev deployment first: npm run integrate`,
    );
  }
});

// STP TC-INT-006 (SRS §3.1.3, §3.4 PostgreSQL): Verify each service connects
// to its schema and that /ready reflects database reachability. (partial: the
// deployed gateway is live and its /ready reports its database up)
describe('gateway', () => {
  it('is live', async () => {
    const res = await get('/health');

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
  });

  it('is ready (can reach its database)', async () => {
    const res = await get('/ready');

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('up');
  });
});

// STP TC-INT-007 (SRS §2.1, §3.5): Verify the API Gateway's /health and /ready
// aggregate the status of every service and report a stopped service as
// unhealthy. (partial: GET /health/services reports all four deployed services
// live and ready; a stopped service is not exercised)
describe('GET /health/services', () => {
  it('reports every capability-thread service live and ready', async () => {
    const res = await get('/health/services');
    const body = (await res.json()) as HealthServicesBody;

    // On failure, show which service is unhappy rather than just "503 != 200".
    expect(body, JSON.stringify(body, null, 2)).toMatchObject({ status: 'ok' });
    expect(res.status).toBe(200);
    expect(body.services.map((s) => s.service)).toEqual([
      'auth',
      'product-search',
      'cart',
      'checkout',
    ]);
    for (const service of body.services) {
      expect(service, service.service).toMatchObject({ live: true, ready: true });
    }
  });
});

// STP TC-INT-006 (SRS §3.1.3, §3.4 PostgreSQL): Verify each service connects
// to its schema. (partial: the gateway reads the seeded users table from the
// deployed database)
describe('database', () => {
  // `npm run integrate` recreates integrationdb from initdb.sql, so the seed
  // row is there. Update this if initdb.sql's seed data changes.
  it('serves the seeded users table through the gateway', async () => {
    const res = await get('/users');

    expect(res.status).toBe(200);
    expect(await res.json()).toContainEqual(expect.objectContaining({ email: 'dev@example.com' }));
  });
});
