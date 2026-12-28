import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { driver, onNode, scenarios } from './fixtures/watch-mode/scenarios.ts';

for (const scenario of scenarios(true))
  test(`node --watch does what Node's does: ${scenario}`, async ({ page }) => {
    test.setTimeout(200_000);
    const node = onNode(scenario);
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: `bu-watch-mode-${scenario.split(' ')[0]}`,
      template: 'hidden-empty',
      persistence: 'ephemeral',
    });
    try {
      await writeOwnerFile(page, '/scratch/drive.cjs', await driver());
      const { out, exit } = await execLine(page, `node drive.cjs ${scenario}`);
      expect(out.replaceAll('\r\n', '\n')).toBe(await node);
      expect(exit).toBe(0);
    } finally {
      await closeOwner(page);
    }
  });
