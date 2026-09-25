import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Each workspace is its own project; `npm test` at the root runs them all,
    // `npm test -w <workspace>` runs just one.
    projects: ['packages/*', 'services/*'],
    environment: 'node',
  },
});
