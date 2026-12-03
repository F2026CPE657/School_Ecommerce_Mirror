import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { resultsDir } from './config.ts';

// What one portion leaves for the next (FQT plan §6-§12, "End state"): the
// simulated customers, guests, products, and orders. Saved to
// fqt/results/<run>/state.json after every change, so a portion can also be
// re-run on its own later in the same run.

export interface CustomerRecord {
  email: string;
  password: string;
  displayName: string;
  id: string;
}

export interface RunState {
  customers: Record<string, CustomerRecord>;
  /** Guest cart session tokens, e.g. G-01. */
  guests: Record<string, string>;
  /** Named products, e.g. P-LOW, P-RACE, P-PRICE. */
  products: Record<string, string>;
  /** Named orders, e.g. "C-01 first order". */
  orders: Record<string, string>;
  /** Anything else a later portion needs, e.g. C-02's default address ID. */
  values: Record<string, string>;
}

function file(): string {
  return join(resultsDir(), 'state.json');
}

let cached: RunState | undefined;

export function state(): RunState {
  if (!cached) {
    cached = existsSync(file())
      ? (JSON.parse(readFileSync(file(), 'utf8')) as RunState)
      : { customers: {}, guests: {}, products: {}, orders: {}, values: {} };
  }
  return cached;
}

/** Changes the state and saves it. */
export function update(change: (s: RunState) => void): void {
  change(state());
  writeFileSync(file(), JSON.stringify(state(), null, 2));
}
