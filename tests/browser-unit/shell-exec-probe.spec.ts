import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

test('script worker replacement probe', async ({ page }) => {
  const root = `${process.env.LAB}/exec-probe/`;
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'exec-probe',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const name of ['parent.cjs', 'replace.sh', 'target.cjs', 'package.json']) {
      await writeOwnerFile(page, `/scratch/${name}`, readFileSync(root + name, 'utf8'));
    }
    const result = await execLine(page, 'node parent.cjs');
    console.log('OBSERVED', JSON.stringify(result));
    expect(result.exit).toBe(0);
    expect(result.out).toContain('PROBE_DONE');
  } finally {
    await closeOwner(page);
  }
});
