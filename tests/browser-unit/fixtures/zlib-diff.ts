import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { inNode } from '../../../packages/isolate-host/tests/closure-files.ts';

export const diffProgram = 'zlib-diff.js';
export const diffFiles = new Map([
  [diffProgram, readFileSync('packages/isolate-host/tests/fixtures/zlib-diff/zlib-diff.js')],
  ['package.json', Buffer.from('{}')],
]);

type Table = Record<string, { group: string; value: unknown }>;

export function compareDiff(run: { exitCode: number | null; stderr: string; stdout: string }) {
  const node = inNode(diffFiles, diffProgram, '');
  expect(node.exitCode, node.stderr).toBe(0);
  expect(run.exitCode, run.stderr).toBe(0);
  const oracle = JSON.parse(node.stdout) as Table;
  const guest = JSON.parse(run.stdout) as Table;
  const counts: Record<string, number> = {};
  for (const [name, row] of Object.entries(oracle)) {
    counts[row.group] = (counts[row.group] ?? 0) + 1;
    // ADR-0573 §1. The two input-mutation differences are pinned in zlib-diff.test.ts.
    if (row.group !== 'declared') expect.soft(guest[name], name).toEqual(row);
  }
  expect(counts).toEqual({ state: 45, load: 1, memory: 8, declared: 2 });
}
