import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Where the FQT driver finds the system under test (FQT plan Section 1.2).
// Every value can be overridden with an environment variable of the same name.

/** The API Gateway, as published by k8s/kind-config.yaml. */
export const GATEWAY_URL = process.env.GATEWAY_URL ?? 'http://localhost:8081';

/** The kind cluster's kubectl context and namespace (k8s/lib.sh). */
export const KUBE_CONTEXT = process.env.KUBE_CONTEXT ?? 'kind-ecommerce';
export const NAMESPACE = process.env.NAMESPACE ?? 'ecommerce';

/** The four domain services, by Deployment name. */
export const SERVICES = ['auth', 'product-search', 'cart', 'checkout'] as const;
export type ServiceName = (typeof SERVICES)[number];

/** Local ports the driver port-forwards each service to, for /internal/* calls. */
export const FORWARD_PORTS: Readonly<Record<ServiceName, number>> = {
  auth: 13001,
  'product-search': 13002,
  cart: 13003,
  checkout: 13004,
};

/** fqt/ */
export const FQT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * This run's results folder: fqt/results/<FQT_RUN_ID>/. global-setup.ts sets
 * FQT_RUN_ID once per run, so every portion writes to the same place.
 */
export function resultsDir(): string {
  const dir = join(FQT_DIR, 'results', process.env.FQT_RUN_ID ?? 'adhoc');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Settings the whole run uses (fqt/README.md, "Settings the run changes"): Auth
 * logs one-time tokens, and the Gateway doesn't throttle the driver. Portion G
 * restores the defaults before its own steps.
 */
export const RUN_SETTINGS = {
  auth: { NODE_ENV: 'development' },
  gateway: { RATE_LIMIT_MAX: '100000' },
} as const;

/** The defaults the run-wide settings replace (null = remove the override). */
export const DEFAULT_SETTINGS = {
  auth: { NODE_ENV: null },
  gateway: { RATE_LIMIT_MAX: '100' },
} as const;
