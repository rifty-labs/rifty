import { expect, test } from '@playwright/test';
import { cases, files } from '../fixtures/small-commands.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

test('Workbench terminal runs npm, Yarn and Next.js build steps and Node children', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'small-commands',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [name, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    for (const [line, output] of cases) {
      const { exit, out } = await execLine(page, line);
      expect(exit, out).toBe(0);
      expect(out.replaceAll('\r\n', '\n'), line).toContain(output);
    }
  } finally {
    await closeOwner(page);
  }
});
