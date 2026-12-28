import { expect, test } from '@playwright/test';
import { files } from '../fixtures/execa.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

test('execa recognises stdin cleanup on child exit', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'execa',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [name, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    expect(await execLine(page, 'node run.mjs')).toEqual({ exit: 0, out: '["","2",7,"tag"]\n' });
  } finally {
    await closeOwner(page);
  }
});
