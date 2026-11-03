import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Each workspace is its own project; `npm test` at the root runs them all,
    // `npm test -w <workspace>` runs just one.
    projects: ['packages/*', 'services/*'],
    environment: 'node',
    // Each worker holds its own PGlite databases (~750 MB). The default (one
    // per CPU) needs ~10 GB on a 14-core laptop, more than Docker Desktop's
    // VM has, so the dev container gets OOM-killed and VS Code asks to reload.
    // Two workers peak at ~1.5 GB and are barely slower than four.
    maxWorkers: 2,
    // Coverage must be configured here at the root; per-project coverage
    // settings are ignored. Run with `npm run test:coverage`.
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**', 'services/*/src/**'],
      reporter: ['text', 'html', 'lcov'],
      reportsDirectory: './coverage',
    },
  },
});
