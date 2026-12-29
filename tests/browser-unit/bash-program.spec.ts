import { expect, test } from '@playwright/test';
import { bashOutput, bashFiles as files } from '../fixtures/bash-program.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

test('zx, spawn, exec and execa run bash', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bash-program',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [name, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    expect(await execLine(page, 'node bash.mjs')).toEqual({ exit: 0, out: bashOutput });
  } finally {
    await closeOwner(page);
  }
});
