import type { FullResult, Reporter } from '@playwright/test/reporter';

/**
 * Prints, after every run, the ways to watch or record the tests and which
 * are on, so nobody has to dig through playwright.config.ts to find them.
 * Adds no output per test; the 'list' reporter does that.
 */
export default class OptionsReporter implements Reporter {
  // Tell Playwright this reporter doesn't print per-test output, so it keeps
  // the 'list' reporter's.
  printsToStdio() {
    return false;
  }

  onEnd(_result: FullResult) {
    const state = (name: string) => (isOn(name) ? 'ON ' : 'off');
    const recorded = isOn('E2E_TRACE') || isOn('E2E_VIDEO');

    console.log(
      [
        '',
        'Watching and recording the e2e tests',
        `  [${state('E2E_TRACE')}] E2E_TRACE=1   trace every test (step-by-step replay); otherwise only failures`,
        `  [${state('E2E_VIDEO')}] E2E_VIDEO=1   record a video of every test (slower)`,
        '',
        '  e.g.  E2E_TRACE=1 E2E_VIDEO=1 npm run test:e2e',
        '',
        '  npm run test:e2e:report   open the HTML report (screenshots, traces, videos) in your browser',
        '  npm run test:e2e:ui       watch the tests run live in your browser (UI mode)',
        recorded ? '\n  This run was recorded: open it with `npm run test:e2e:report`.' : '',
        '',
      ].join('\n'),
    );
  }
}

function isOn(name: string): boolean {
  return ['1', 'true', 'yes', 'on'].includes((process.env[name] ?? '').toLowerCase());
}
