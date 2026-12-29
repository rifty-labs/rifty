import { type Page, expect, test } from '@playwright/test';
import { STATFS_PROGRAM, statfsAgrees } from '../fixtures/statfs-program.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

async function said(page: Page, persistence: 'required' | 'ephemeral'): Promise<string> {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: `statfs-${persistence}`,
    template: 'hidden-empty',
    persistence,
  });
  try {
    await writeOwnerFile(page, '/scratch/statfs.cjs', STATFS_PROGRAM);
    const { exit, out } = await execLine(page, 'node statfs.cjs');
    expect(exit, out).toBe(0);
    return out;
  } finally {
    await closeOwner(page);
  }
}

test('fs.statfs of a stored project is what the browser gives the site', async ({ page }) => {
  const out = await said(page, 'required');
  const estimate = await page.evaluate(() => navigator.storage.estimate());
  expect(statfsAgrees(out, estimate), out).toEqual({ answers: 3, quota: true, free: true });
});

test('fs.statfs of a project in memory is refused by name', async ({ page }) => {
  const refusal = (name: string) => ({
    name: 'NotImplementedError',
    message: `Not implemented: ${name} (nothing measures the space of a store in memory)`,
  });
  const out = await said(page, 'ephemeral');
  expect(
    out
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
  ).toEqual([refusal('fs.promises.statfs'), refusal('fs.statfs'), refusal('fs.promises.statfs')]);
});
