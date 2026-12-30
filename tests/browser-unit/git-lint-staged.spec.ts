import { expect, test } from '@playwright/test';
import { filesFor, steps } from '../fixtures/lint-staged.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

for (const version of [16, 17])
  test(`husky 9 and lint-staged ${version} preserve partial edits and recover on failure`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: `lint-staged-${version}`,
      template: 'hidden-empty',
      persistence: 'ephemeral',
    });
    try {
      for (const [file, text] of Object.entries(filesFor(version)))
        await writeOwnerFile(page, `/scratch/${file}`, text);
      for (const [line, code] of steps(true)) {
        const { exit, out } = await execLine(page, line);
        expect(exit, `${line}\n${out}`).toBe(code);
      }
    } finally {
      await closeOwner(page);
    }
  });
