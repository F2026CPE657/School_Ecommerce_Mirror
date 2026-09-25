import { defineConfig } from 'vitest/config';

// Integration tests: real HTTP against the running dev deployment. Not part of
// `npm test`; run with `npm run test:integration` after `npm run integrate`.
export default defineConfig({
  test: {
    include: ['**/*.test.ts'],
    environment: 'node',
    // Real network calls; allow for a slow first request.
    testTimeout: 15_000,
  },
});
