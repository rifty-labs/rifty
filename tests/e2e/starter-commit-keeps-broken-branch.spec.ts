import { type Page, expect, test } from '@playwright/test';
import {
  commandOutputAfterEcho,
  expectViteDevServerReady,
  insertTerminalLineSettled,
  openShellTerminal,
  pickStarter,
  terminalBuffer,
} from './helpers/playground.ts';

/** What `line` printed, once it settled. */
async function output(page: Page, line: string): Promise<string> {
  const shell = await openShellTerminal(page);
  await insertTerminalLineSettled(page, line, 60_000, shell);
  return commandOutputAfterEcho(await terminalBuffer(page, shell), line) ?? '';
}

// H61: the starter commit runs at every open; it must not replace a branch the user has commits on.
for (const [state, spoil] of [
  ['garbage', 'echo garbage > .git/refs/heads/main'],
  ['removed', 'rm .git/refs/heads/main'],
] as const) {
  test(`a branch ref ${state} stays as it was after a reload: history, index and no new root`, async ({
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
    const shell = await openShellTerminal(page);
    for (const line of [
      'git config user.name U && git config user.email u@x',
      'echo one >> README.md && git commit -am one',
      'echo two >> README.md && git commit -am two',
      'git log -1 --format=%H > .git/h61-tip',
      'echo staged > staged.txt && git add staged.txt',
      spoil,
    ])
      await insertTerminalLineSettled(page, line, 60_000, shell);
    await page.keyboard.press('ControlOrMeta+KeyS');
    await expect(
      page.locator('.rf-toast[data-tone="success"]').filter({ hasText: /^Saved$/ }),
    ).toBeVisible({ timeout: 90_000 });

    await page.reload();
    await expectViteDevServerReady(page, 5174, 90_000);
    await expect(page.locator('[data-testid="launcher"]')).toHaveCount(0);
    const ref = await output(page, 'cat .git/refs/heads/main');
    if (state === 'garbage') expect(ref).toContain('garbage');
    else expect(ref).toContain('No such file');
    const history = await output(page, 'git log --format=%s $(cat .git/h61-tip)');
    expect(history).toMatch(/two\s+one\s+Initial commit/);
    expect(await output(page, 'git status --short')).toContain('A  staged.txt');
    expect(errors).toEqual([]);
  });
}

// H61 as first filed: the branch ref gone and a .git/config git refuses. The starter commit leaves
// the branch; the project opens with Source Control degraded (H60); repaired, the history is back.
test('a removed branch ref beside a .git/config git refuses: the project opens with Source Control degraded', async ({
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
  for (const line of [
    'git config user.name U && git config user.email u@x',
    'echo one >> README.md && git commit -am one',
    'git log -1 --format=%H > .git/h61-tip',
    'echo staged > staged.txt && git add staged.txt',
    'rm .git/refs/heads/main',
    "echo '[broken' >> .git/config",
  ])
    await insertTerminalLineSettled(page, line, 60_000, shell);
  await page.keyboard.press('ControlOrMeta+KeyS');
  await expect(
    page.locator('.rf-toast[data-tone="success"]').filter({ hasText: /^Saved$/ }),
  ).toBeVisible({ timeout: 90_000 });

  await page.reload();
  await expectViteDevServerReady(page, 5174, 90_000);
  await expect(page.locator('[data-testid="launcher"]')).toHaveCount(0);
  const warning = page.locator('[data-health-scope="scm"]');
  await expect(warning).toContainText('Source control refresh failed', { timeout: 90_000 });
  expect(await output(page, 'cat .git/refs/heads/main')).toContain('No such file');

  // With its branch back the panel's own refusal is the config's.
  shell = await openShellTerminal(page);
  await insertTerminalLineSettled(page, 'cat .git/h61-tip > .git/refs/heads/main', 60_000, shell);
  await warning.getByRole('button', { name: 'Retry scm' }).click();
  await expect(page.locator('.rf-toast[data-tone="error"]')).toContainText(
    /scm recovery failed: .*bad config line \d+ in file \.git\/config/,
    { timeout: 30_000 },
  );
  await insertTerminalLineSettled(
    page,
    `node -e "const fs=require('fs');fs.writeFileSync('.git/config',fs.readFileSync('.git/config','utf8').split('[broken')[0])"`,
    60_000,
    shell,
  );
  await expect(warning).toHaveCount(0, { timeout: 30_000 });
  expect(await output(page, 'git status --short')).toContain('A  staged.txt');
  const log = await output(page, 'git log --format=%s');
  expect(log).toMatch(/one\s+Initial commit/);
  expect(log.match(/Initial commit/g)).toHaveLength(1);
  expect(errors).toEqual([]);
});
