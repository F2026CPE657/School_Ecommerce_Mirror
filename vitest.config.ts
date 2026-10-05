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
      reporter: ['text', 'html', 'lcov'],
      reportsDirectory: './coverage',
    },
  },
});
