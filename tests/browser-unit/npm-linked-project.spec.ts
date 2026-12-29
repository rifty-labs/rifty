import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { LINKED_LINES, LINKED_PROJECT, linkedOnNode } from '../fixtures/npm-linked-project.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal. The lock and the disk against real npm: `npm-links.parity.test.ts`.
test('a project with `file:` dependencies installs and runs as on Node', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'npm-linked-project',
    persistence: 'ephemeral',
    hiddenEmptyBoot: true,
  });
  try {
    for (const [path, text] of Object.entries(LINKED_PROJECT))
      await writeOwnerFile(page, `/scratch/${path}`, text);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const outputs: string[] = [];
    for (const line of LINKED_LINES)
      outputs.push(stripVTControlCharacters((await execLine(page, line)).out));
    expect(outputs).toEqual(linkedOnNode());
  } finally {
    await closeOwner(page);
  }
});
