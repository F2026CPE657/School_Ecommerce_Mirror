import { BaseSequencer } from 'vitest/node';
import type { TestSpecification } from 'vitest/node';
import { defineConfig } from 'vitest/config';

// The FQT driver (fqt/README.md): portions A to H against the kind deployment,
// one file per portion, run one at a time in name order, since later portions
// use what earlier ones left behind (fqt/README.md). Not part of `npm test`;
// run with `npm run fqt`.

/** Same-run portions share fqt/results/<FQT_RUN_ID>/; set it to re-run a portion in an earlier run. */
const runId = process.env.FQT_RUN_ID ?? new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
// For global-setup.ts, which runs in this process.
process.env.FQT_RUN_ID = runId;

/** Portion files in name order (a-..., b-..., ...) instead of Vitest's default. */
class PortionOrder extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return [...files].sort((a, b) => a.moduleId.localeCompare(b.moduleId));
  }
}

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['portions/**/*.test.ts'],
    environment: 'node',
    env: { FQT_RUN_ID: runId },
    globalSetup: ['./global-setup.ts'],
    setupFiles: ['./portion-setup.ts'],
    fileParallelism: false,
    sequence: { sequencer: PortionOrder },
    // Steps wait on real lifetimes, restarts, and timeouts.
    testTimeout: 120_000,
    hookTimeout: 300_000,
    // One line per step on screen; the full record in fqt/results/<run>/.
    reporters: ['./reporter.ts', ['junit', { outputFile: `results/${runId}/junit.xml` }]],
  },
});
