import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect } from 'vitest';

import { resultsDir } from './config.ts';

// The test log's evidence (FQT plan Section 9.3): every request and response,
// configuration change, and database or log check, tagged with the step that
// made it. Written to fqt/results/<run>/evidence.jsonl, one JSON object per
// line, so the terminal output can stay one line per step.

/** The running step's name, e.g. "B-1  register C-01 ...". */
function step(): string {
  try {
    return expect.getState().currentTestName ?? '(setup)';
  } catch {
    return '(setup)';
  }
}

export function record(kind: string, data: Record<string, unknown>): void {
  const line = JSON.stringify({ at: new Date().toISOString(), step: step(), kind, ...data });
  appendFileSync(join(resultsDir(), 'evidence.jsonl'), line + '\n');
}

/** A free-text note in the evidence, e.g. an Ops action. */
export function note(text: string): void {
  record('note', { text });
}
