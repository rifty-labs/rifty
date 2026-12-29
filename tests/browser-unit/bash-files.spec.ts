import { expect, test } from '@playwright/test';
import { checks, files } from '../fixtures/bash-files.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

test('bash files from npm scripts, Node, git pre-commit and Husky', async ({ page }) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bash-files',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [name, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    for (const [line, contains = '', status = 0] of checks(true)) {
      const { exit, out } = await execLine(page, line);
      expect(exit, `${line}\n${out}`).toBe(status);
      expect(out.replaceAll('\r\n', '\n'), line).toContain(contains);
    }
  } finally {
    await closeOwner(page);
  }
});
