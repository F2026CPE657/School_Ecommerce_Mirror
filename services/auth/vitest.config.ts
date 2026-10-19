import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: '@ecommerce/auth',
    environment: 'node',
    // Each test file starts its own PGlite database (see test/harness.ts),
    // which takes a lot of memory. Running the files in parallel can run a
    // small machine out of memory, so run them one at a time.
    fileParallelism: false,
  },
});
