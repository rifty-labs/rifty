// Each way a process ends, with events, ticks and timers already due to it: what still comes is
// Node's. COI; no-COI: tests/no-coi/no-coi-process-ends.spec.ts.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

const program = fileURLToPath(new URL('./fixtures/process-ends.cjs', import.meta.url));

test('what still reaches a process that has ended: nothing, as in Node', async ({ page }) => {
  test.setTimeout(120_000);
  const node = execFileSync(process.execPath, [program], { encoding: 'utf8' });
  expect(node).toContain('signal\n  = null SIGTERM');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'process-ends',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/process-ends.cjs', readFileSync(program, 'utf8'));
    const run = await execLine(page, 'node process-ends.cjs');
    expect(run.out.replaceAll('\r', '')).toBe(node);
  } finally {
    await closeOwner(page);
  }
});
