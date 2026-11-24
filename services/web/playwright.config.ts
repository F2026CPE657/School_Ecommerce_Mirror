import { join } from 'node:path';

import { defineConfig, devices } from '@playwright/test';

// End-to-end tests: a real browser (Chromium) drives the storefront the way a
// shopper would. Vite serves the page; the tests answer its /api calls with a
// fake backend (e2e/fake-backend.ts), so no gateway, services or database are
// needed. Run with `npm run test:e2e` (here or at the repo root).
//
// Recording is off by default to keep runs light. Turn it on with:
//   E2E_TRACE=1  a trace (step-by-step replay) of every test, not just failures
//   E2E_VIDEO=1  a video of every test
// e.g. `E2E_TRACE=1 E2E_VIDEO=1 npm run test:e2e`, then `npm run test:e2e:report`.
// e2e/options-reporter.ts prints these options after every run.

const PORT = 3105; // Not 3005, so it can run beside `npm run dev:web`.

// Everything Playwright writes goes under the root node_modules/.cache, not
// next to the tests: in the dev container /workspace is the Windows drive
// shared in (9p/drvfs), which refuses some of the file copies Playwright makes
// while saving traces and building the report (EPERM: copyfile). node_modules
// is a Linux volume, git already ignores it, and it survives restarts.
// The report path is repeated in the test:e2e:report script.
const OUTPUT = join(import.meta.dirname, '../../node_modules/.cache/freshcart-e2e');

const on = (name: string) => ['1', 'true', 'yes', 'on'].includes((process.env[name] ?? '').toLowerCase());

export default defineConfig({
  testDir: './e2e',
  // Raw traces, videos and screenshots, per test.
  outputDir: join(OUTPUT, 'results'),
  // One browser at a time: easy on low-powered machines and the dev container.
  workers: 1,
  fullyParallel: false,
  // Fail CI if a stray test.only was committed.
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ['list'],
    // Screenshots, traces and videos are viewed in this report
    // (`npm run test:e2e:report`). Never opened automatically: the dev
    // container has no desktop to open it on.
    ['html', { open: 'never', outputFolder: join(OUTPUT, 'report') }],
    ['./e2e/options-reporter.ts'],
  ],
  use: {
    baseURL: `http://localhost:${PORT}`,
    // A trace records each step: the page's DOM before and after, network
    // calls and console output. Kept for failures unless E2E_TRACE is set.
    trace: on('E2E_TRACE') ? 'on' : 'retain-on-failure',
    // Videos are heavier to record (encoding), so only when asked.
    video: on('E2E_VIDEO') ? 'on' : 'off',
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
