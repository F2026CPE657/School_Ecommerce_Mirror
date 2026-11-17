import { defineConfig, devices } from '@playwright/test';

// End-to-end tests: a real browser (Chromium) drives the storefront the way a
// shopper would. Vite serves the page; the tests answer its /api calls with a
// fake backend (e2e/fake-backend.ts), so no gateway, services or database are
// needed. Run with `npm run test:e2e` (here or at the repo root).

const PORT = 3105; // Not 3005, so it can run beside `npm run dev:web`.

export default defineConfig({
  testDir: './e2e',
  // One browser at a time: easy on low-powered machines and the dev container.
  workers: 1,
  fullyParallel: false,
  // Fail CI if a stray test.only was committed.
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    // A trace (DOM snapshots, network, console) of a failing test, for
    // `npx playwright show-trace`.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
