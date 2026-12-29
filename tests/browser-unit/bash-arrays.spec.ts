import { expect, test } from '@playwright/test';
import { build, output, terminal } from '../fixtures/bash-arrays.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

test('conditional and array arguments in the terminal and an npm build', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bash-arrays',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [file, text] of Object.entries(build))
      await writeOwnerFile(page, `/scratch/${file}`, text);
    expect(await execLine(page, terminal)).toEqual({ exit: 0, out: 'two words\n' });
    const result = await execLine(page, 'npm run build');
    expect(result.exit, result.out).toBe(0);
    expect(await execLine(page, 'cat build.json')).toEqual({ exit: 0, out: output });
  } finally {
    await closeOwner(page);
  }
});
