import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Each workspace is its own project; `npm test` at the root runs them all,
    // `npm test -w <workspace>` runs just one.
    projects: ['packages/*', 'services/*'],
    environment: 'node',
    // Coverage must be configured here at the root; per-project coverage
    // settings are ignored. Run with `npm run test:coverage`.
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**', 'services/*/src/**'],
      // server.ts files only wire things up and listen on a port; the logic
      // they call (createApp, etc.) is covered through app.ts.
      exclude: ['packages/*/src/server.ts', 'services/*/src/server.ts', "packages/shared/src/index.ts"],
      reporter: ['text', 'html', 'lcov', 'cobertura'],
      reportsDirectory: './coverage',
      // `vitest --coverage` exits non-zero if any total drops below these,
      // which fails the CI job and blocks the merge request.
      thresholds: {
        statements: 80,
        branches: 80,
        functions: 80,
        lines: 80,
      },
    },
  },
});
