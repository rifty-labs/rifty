// Probe (docs-followups item 8): the status bar's language for files the editor opens, by extension.
import { expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  openShellTerminal,
  runTerminalLineSettled,
} from './helpers/playground.ts';

test('probe: language label by extension', async ({ page }) => {
  test.setTimeout(180_000);
  await bootProjectFiles(page);
  await openShellTerminal(page);
  const names = ['vite.config.mts', 'probe.cts', 'probe.ts', 'probe.mjs'];
  for (const name of names)
    await runTerminalLineSettled(page, `printf 'export default 1;\\n' > ${name}`);
  const label = page.locator('.rf-status__language');
  const rows: Record<string, string> = {};
  for (const name of names) {
    const item = page.getByRole('treeitem', {
      name: new RegExp(`^${name.replaceAll('.', '\\.')}`),
    });
    await expect(item).toBeVisible({ timeout: 30_000 });
    await item.click();
    await expect(
      page.getByRole('tab', { name: new RegExp(name.replaceAll('.', '\\.')) }).first(),
    ).toBeVisible();
    await expect.poll(() => label.innerText(), { timeout: 10_000 }).not.toBe('');
    await page.waitForTimeout(500);
    rows[name] = await label.innerText();
  }
  console.log(`ROWS ${JSON.stringify(rows)}`);
});
