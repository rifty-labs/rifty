import { expect, test } from '@playwright/test';
import { WRITE_COMMIT } from '../fixtures/scm-history.ts';
import {
  expectViteDevServerReady,
  insertTerminalLineSettled,
  openShellTerminal,
  pickStarter,
} from './helpers/playground.ts';

test('GIT stays closed on invalid history and opens after repair without a page error', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Workbench targets fresh Chromium');
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await pickStarter(page, 'project-files');
  await expectViteDevServerReady(page, 5174, 90_000);
  const shell = await openShellTerminal(page);
  const run = (line: string) => insertTerminalLineSettled(page, line, 60_000, shell);
  const script = Buffer.from(WRITE_COMMIT).toString('base64');
  await run(
    `node -e "require('fs').writeFileSync('history.cjs',Buffer.from('${script}','base64'))"`,
  );
  await run('node history.cjs 1700000000000000000 nanoseconds');

  const git = page.getByRole('tab', { name: 'GIT', exact: true });
  const warning = page.locator('[data-health-scope="scm"]');
  await expect(warning).toContainText('Source control refresh failed', { timeout: 30_000 });
  await git.click();
  await expect
    .soft(page.locator('.rf-toast[data-tone="error"]'))
    .toContainText('Invalid SCM identity timestamp');
  await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(warning.getByRole('button', { name: 'Retry scm' })).toBeVisible();
  expect(errors).toEqual([]);

  await run('node history.cjs 1700000001 corrected');
  await git.click();
  await expect(page.locator('.rf-scm__commit').first()).toContainText('corrected', {
    timeout: 30_000,
  });
  await expect(warning).toHaveCount(0);
  expect(errors).toEqual([]);
});
