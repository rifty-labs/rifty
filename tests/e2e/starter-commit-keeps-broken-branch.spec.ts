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
