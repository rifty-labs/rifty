import { expect, test } from '@playwright/test';
import {
  expectViteDevServerReady,
  insertTerminalLineSettled,
  openShellTerminal,
  pickStarter,
} from './helpers/playground.ts';

const BREAK = "echo '[broken' >> .git/config";
const REPAIR = `node -e "const fs=require('fs');fs.writeFileSync('.git/config',fs.readFileSync('.git/config','utf8').replace('[broken\\n',''))"`;

test('a .git/config git refuses keeps the project open; Source Control names it and recovers after repair', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Workbench targets fresh Chromium');
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await pickStarter(page, 'project-files');
  await expectViteDevServerReady(page, 5174, 90_000);
  let shell = await openShellTerminal(page);
  await insertTerminalLineSettled(page, BREAK, 60_000, shell);
  await page.keyboard.press('ControlOrMeta+KeyS');
  await expect(
    page.locator('.rf-toast[data-tone="success"]').filter({ hasText: /^Saved$/ }),
  ).toBeVisible({ timeout: 90_000 });

  // Git refuses every command on this file; the project around it still opens.
  await page.reload();
  await expectViteDevServerReady(page, 5174, 90_000);
  await expect(page.locator('[data-testid="launcher"]')).toHaveCount(0);
  await expect(
    page.locator('.rf-row[role="treeitem"][data-kind="file"]', { hasText: 'package.json' }),
  ).toBeVisible();
  const warning = page.locator('[data-health-scope="scm"]');
  await expect(warning).toContainText('Source control refresh failed', { timeout: 90_000 });
  await warning.getByRole('button', { name: 'Retry scm' }).click();
  await expect(page.locator('.rf-toast[data-tone="error"]')).toContainText(
    'bad config line 8 in file .git/config',
  );

  // Repaired in the terminal, without a reload.
  shell = await openShellTerminal(page);
  await insertTerminalLineSettled(page, REPAIR, 60_000, shell);
  await expect(warning).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('tab', { name: 'GIT', exact: true }).click();
  await expect(page.locator('.rf-scm__commit').first()).toContainText('Initial commit', {
    timeout: 30_000,
  });
  expect(errors).toEqual([]);
});
