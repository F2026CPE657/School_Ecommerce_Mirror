import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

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
    // The page calls the API on its own origin under /api, exactly as it will
    // once the gateway serves it (see src/api.ts). In development, Vite
    // forwards those calls to the gateway, dropping the /api prefix (the
    // gateway's routes are /auth, /products, ...).
    proxy: {
      '/api': {
        target: process.env.GATEWAY_URL ?? 'http://localhost:3000',
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
  test: {
    // Server tests run in Node; component tests opt into a browser-like DOM
    // with a `@vitest-environment jsdom` comment at the top of the file.
    environment: 'node',
  },
});
