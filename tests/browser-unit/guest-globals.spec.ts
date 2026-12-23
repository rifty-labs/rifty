import { expect, test } from '@playwright/test';
import { guestGlobalsExpected, guestGlobalsProgram } from '../fixtures/guest-globals.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal (ADR-0634). axios, which picks its transport by them: fetch-loopback.spec.ts.
test('a program sees the globals Node has, not the browser Worker it runs in', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'guest-globals',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/main.cjs', guestGlobalsProgram);
    const run = await execLine(page, 'node main.cjs');
    expect(run.out.replaceAll('\r\n', '\n')).toBe(guestGlobalsExpected('coi'));
    expect(run.exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
