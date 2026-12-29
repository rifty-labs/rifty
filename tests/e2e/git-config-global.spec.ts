import { expect, test } from '@playwright/test';
import {
  insertTerminalLineSettled,
  openLauncher,
  openShellTerminal,
  pickStarter,
  terminalBuffer,
} from './helpers/playground.ts';

test('terminal and Source Control share the saved project’s Git identity across reload', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Workbench requires cross-origin isolation');
  test.setTimeout(240_000);
  await page.goto('/');
  await pickStarter(page, 'project-files');
  await expect(page.getByText(/LIVE :/)).toBeVisible({ timeout: 90_000 });
  await openLauncher(page);
  await page.getByRole('button', { name: /^Projects/ }).click();
  await page.click('[data-action="save-scratch"]');
  const dialog = page.locator('.rf-dialog[role="dialog"]');
  await dialog.locator('input.rf-dialog__input').fill('Git identity');
  await dialog.getByRole('button', { name: 'Save project' }).click();
  await expect(page.locator('.rf-pcard', { hasText: 'Git identity' }).first()).toHaveAttribute(
    'data-active',
    'true',
    { timeout: 90_000 },
  );
  await page.locator('.rf-launcher__close').click();
  let shell = await openShellTerminal(page);
  const run = (line: string) => insertTerminalLineSettled(page, line, 60_000, shell);
  const output = (text: string) =>
    expect.poll(() => terminalBuffer(page, shell), { timeout: 30_000 }).toContain(text);
  await run(
    'git config --global user.name Ada && git config --global user.email ada@example.invalid',
  );
  await run(
    'git config --global init.defaultBranch trunk && git init -q /tmp/sub && cat /tmp/sub/.git/HEAD',
  );
  await output('ref: refs/heads/trunk');
  await run('echo terminal > item && git add item && git commit -qm terminal');
  await run('git log -1 --format=%s/%an/%ae');
  await output('terminal/Ada/ada@example.invalid');
  await page.keyboard.press('ControlOrMeta+KeyS');
  await expect(
    page.locator('.rf-toast[data-tone="success"]').filter({ hasText: /^Saved$/ }),
  ).toBeVisible({ timeout: 90_000 });
  await page.reload();
  await expect(page.locator('[data-action="open-launcher"] .rf-chip__name')).toHaveText(
    'Git identity',
    { timeout: 90_000 },
  );
  shell = await openShellTerminal(page);
  await run('echo panel > item && git add item && git config --global commit.gpgsign true');
  await page.getByRole('tab', { name: 'GIT', exact: true }).click();
  await expect(
    page.locator('.rf-scm__group').first().locator('.rf-scm__row', { hasText: 'item' }),
  ).toBeVisible({ timeout: 30_000 });
  await page.getByLabel('Commit message').fill('blocked');
  await page.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(
    page
      .locator('.rf-toast[data-tone="error"]')
      .filter({ hasText: 'git config commit.gpgsign false' }),
  ).toContainText('git commit --no-gpg-sign');
  await run('git log -1 --format=before-%s && git diff --cached -- item');
  await output('before-terminal');
  await output('+panel');
  await run('git config commit.gpgsign false');
  await page.getByLabel('Commit message').fill('panel');
  await page.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(page.locator('.rf-scm__commit', { hasText: 'panel' })).toBeVisible({
    timeout: 30_000,
  });
  await run('git log -1 --format=%s/%an/%ae');
  await output('panel/Ada/ada@example.invalid');
  // A bad file must leave the terminal, where it is repaired.
  await run('cp ~/.gitconfig ~/good && echo "[bad" >> ~/.gitconfig');
  await page.keyboard.press('ControlOrMeta+KeyS');
  await expect(
    page.locator('.rf-toast[data-tone="success"]').filter({ hasText: /^Saved$/ }),
  ).toBeVisible({ timeout: 90_000 });
  await page.reload();
  const warning = page.locator('[data-health-scope="scm"]');
  await expect(warning).toContainText('Source control refresh failed', { timeout: 90_000 });
  await page.locator('[data-action="recover-scm"]').click();
  const failure = page.locator('.rf-toast[data-tone="error"]');
  await expect(failure).toContainText('bad config line');
  await expect(failure).toContainText('/home/rifty/.gitconfig');
  shell = await openShellTerminal(page);
  await run('cp ~/good ~/.gitconfig');
  await expect(warning).toHaveCount(0, { timeout: 30_000 });
  // `pickStarter` takes any error on the screen for its own.
  await expect(failure).toHaveCount(0);
  await pickStarter(page, 'node-worker');
  shell = await openShellTerminal(page);
  await run('git config --global user.name; echo lookup=$?');
  await output('lookup=1');
});
