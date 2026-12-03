import type { Reporter, TestCase, TestModule, TestSuite } from 'vitest/node';

// The FQT driver's terminal output (fqt/README.md, "Reading the output"): one
// line per step, grouped by portion, with a verdict, then a summary and the
// reason for every failure. Full evidence is in fqt/results/<run>/.

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = (s: string) => paint(32, s);
const red = (s: string) => paint(31, s);
const yellow = (s: string) => paint(33, s);
const dim = (s: string) => paint(2, s);
const bold = (s: string) => paint(1, s);

const SYMBOL = { passed: green('PASS'), failed: red('FAIL'), skipped: yellow('SKIP'), pending: yellow('SKIP') } as const;

export default class FqtReporter implements Reporter {
  private lastHeading = '';
  private counts = { passed: 0, failed: 0, skipped: 0 };
  private failures: { name: string; reason: string }[] = [];

  onTestRunStart(): void {
    console.log(bold(`\nFreshCart FQT driver  ·  run ${process.env.FQT_RUN_ID}`));
    console.log(dim(`Evidence: fqt/results/${process.env.FQT_RUN_ID}/evidence.jsonl\n`));
  }

  onTestCaseResult(test: TestCase): void {
    this.heading(test);
    const result = test.result();
    const state = result.state as keyof typeof SYMBOL;
    if (state === 'passed') this.counts.passed += 1;
    else if (state === 'failed') this.counts.failed += 1;
    else this.counts.skipped += 1;

    const ms = test.diagnostic()?.duration ?? 0;
    const time = state === 'passed' || state === 'failed' ? dim(`  ${formatMs(ms)}`) : '';
    console.log(`  ${SYMBOL[state] ?? state}  ${test.name}${time}`);

    if (state === 'failed') {
      const reason = firstLine(result.errors?.[0]?.message ?? 'failed');
      console.log(`        ${red('↳')} ${reason}`);
      this.failures.push({ name: test.name, reason });
    }
  }

  onTestModuleEnd(module: TestModule): void {
    // A portion whose setup failed has no step results; say so.
    const errors = module.errors();
    for (const error of errors) {
      console.log(`  ${red('FAIL')}  ${module.moduleId.split(/[\\/]/).at(-1)} setup: ${firstLine(error.message ?? String(error))}`);
      this.failures.push({ name: 'setup', reason: firstLine(error.message ?? String(error)) });
      this.counts.failed += 1;
    }
  }

  onTestRunEnd(): void {
    const { passed, failed, skipped } = this.counts;
    console.log('\n' + bold('Summary'));
    const skippedNote = skipped ? `   ${yellow(`${skipped} skipped`)}` : '';
    console.log(`  ${green(`${passed} passed`)}   ${failed ? red(`${failed} failed`) : '0 failed'}${skippedNote}`);
    if (this.failures.length) {
      console.log('\n' + bold('Failed steps'));
      for (const f of this.failures) console.log(`  ${red('FAIL')}  ${f.name}\n        ${f.reason}`);
    }
    console.log(dim(`\nResults: fqt/results/${process.env.FQT_RUN_ID}/\n`));
  }

  /** Prints the portion (and nested group) heading when it changes. */
  private heading(test: TestCase): void {
    const suites: string[] = [];
    let parent: TestCase['parent'] | TestSuite['parent'] = test.parent;
    while (parent && parent.type === 'suite') {
      suites.unshift(parent.name);
      parent = parent.parent;
    }
    const heading = suites.join('  ›  ');
    if (heading === this.lastHeading) return;
    const [portion, ...groups] = suites;
    const [lastPortion] = this.lastHeading.split('  ›  ');
    if (portion !== lastPortion) console.log('\n' + bold(portion ?? ''));
    if (groups.length) console.log(dim(`  ${groups.join('  ›  ')}`));
    this.lastHeading = heading;
  }
}

function firstLine(message: string): string {
  // Drop Vitest's "// Object.is equality" tail; keep the readable part.
  return message.split('\n')[0]!.replace(/\s*\/\/ Object\.is equality$/, '');
}

function formatMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}
