import react from '@vitejs/plugin-react';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  server: {
    // Unique per service so everything can run side by side in the dev
    // container (see the port table in the root README).
    port: 3005,
    strictPort: true,
    // Listen on IPv4 as well. Plain "localhost" can bind to IPv6 [::1] only,
    // which VS Code's port forwarding doesn't reliably reach (a blank page).
    host: true,
    // The page calls the API on its own origin under /api, as it does when
    // the gateway serves it (see src/api.ts). In development, Vite forwards
    // those calls to the gateway unchanged (its API is under /api too).
    proxy: {
      '/api': {
        target: process.env.GATEWAY_URL ?? 'http://localhost:3000',
      },
    },
  },
  test: {
    // Server tests run in Node; component tests opt into a browser-like DOM
    // with a `@vitest-environment jsdom` comment at the top of the file.
    environment: 'node',
    // e2e/ holds the Playwright browser tests (`npm run test:e2e`), which
    // Vitest can't run.
    exclude: [...configDefaults.exclude, 'e2e/**'],
    // Shared settings for the component tests (test/setup.ts).
    setupFiles: ['./test/setup.ts'],
  },
});
