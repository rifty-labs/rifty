import { expect, test } from '@playwright/test';
import { scenarios } from '../fixtures/execa.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

for (const { title, files, command, stdout } of scenarios)
  test(`execa ${title}`, async ({ page }) => {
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
      expect(await execLine(page, command)).toEqual({ exit: 0, out: stdout });
    } finally {
      await closeOwner(page);
    }
  });
