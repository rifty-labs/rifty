import { expect, test } from '@playwright/test';
import {
  expectViteDevServerReady,
  insertTerminalLineSettled,
  openShellTerminal,
  pickStarter,
} from './helpers/playground.ts';

/** The config again without what follows `from`. */
const cut = (from: string) =>
  `node -e "const fs=require('fs');fs.writeFileSync('.git/config',fs.readFileSync('.git/config','utf8').split('${from}')[0])"`;
const INCLUDE = { REPAIR: cut('[include]') };
/** What git refuses, and its word on it in the panel. */
const ROWS: Record<string, { BREAK: string; REPAIR: string; says: string }> = {
  'a bad line': {
    BREAK: "echo '[broken' >> .git/config",
    REPAIR: cut('[broken'),
    says: 'bad config line \\d+ in file \\.git/config',
  },
  'an include of itself': {
    ...INCLUDE,
    BREAK: 'git config include.path config',
    says: 'exceeded maximum include depth \\(10\\)',
  },
  'an include of a directory': {
    ...INCLUDE,
    BREAK: 'git config include.path ../src',
    says: 'bad config line \\d+ in file \\.git/config',
  },
  'an include of the home of another user': {
    ...INCLUDE,
    BREAK: "git config include.path '~bob/x'",
    says: 'git\\.config\\.include\\.user \\(~bob/x\\)',
  },
};

// One after another: each boots a dev server twice.
test.describe.configure({ mode: 'default' });
for (const [name, { BREAK, REPAIR, says }] of Object.entries(ROWS)) {
  test(`${name}: a .git/config git refuses keeps the project open; Source Control names it and recovers after repair`, async ({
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
    const git = page.getByRole('tab', { name: 'GIT', exact: true });
    const files = page.getByRole('tab', { name: 'Files', exact: true });
    const panel = page.locator('.rf-scm');
    await git.click();
    await expect(panel).toContainText('Initial commit', { timeout: 30_000 });
    let shell = await openShellTerminal(page);
    await insertTerminalLineSettled(page, 'echo edited >> README.md', 60_000, shell);
    await insertTerminalLineSettled(page, BREAK, 60_000, shell);
    await page.keyboard.press('ControlOrMeta+KeyS');
    await expect(
      page.locator('.rf-toast[data-tone="success"]').filter({ hasText: /^Saved$/ }),
    ).toBeVisible({ timeout: 90_000 });

    // Git refuses every command on this file; the project around it still opens.
    await page.reload();
    await expectViteDevServerReady(page, 5174, 90_000);
    await expect(page.locator('[data-testid="launcher"]')).toHaveCount(0);
    // The GIT tab comes back with the page: nothing was read, so it claims neither clean nor no commits.
    await expect(panel).toContainText('Git status unavailable', { timeout: 30_000 });
    await expect(panel).toContainText('History unavailable');
    await expect(panel).not.toContainText(/Working tree clean|No commits/);
    await expect(panel.getByRole('button', { name: 'Commit', exact: true })).toBeDisabled();
    await files.click();
    await expect(
      page.locator('.rf-row[role="treeitem"][data-kind="file"]', { hasText: 'package.json' }),
    ).toBeVisible();
    const warning = page.locator('[data-health-scope="scm"]');
    await expect(warning).toContainText('Source control refresh failed', { timeout: 90_000 });
    const refusal = page.locator('.rf-toast[data-tone="error"]');
    await git.click();
    await expect(refusal).toContainText(new RegExp(`Could not open Git: .*${says}`), {
      timeout: 30_000,
    });
    await expect(files).toHaveAttribute('aria-selected', 'true');
    await warning.getByRole('button', { name: 'Retry scm' }).click();
    await expect(refusal).toContainText(new RegExp(`scm recovery failed: .*${says}`), {
      timeout: 30_000,
    });

    // Repaired in the terminal, without a reload.
    shell = await openShellTerminal(page);
    await insertTerminalLineSettled(page, REPAIR, 60_000, shell);
    await expect(warning).toHaveCount(0, { timeout: 30_000 });
    await git.click();
    await expect(page.locator('.rf-scm__commit').first()).toContainText('Initial commit', {
      timeout: 30_000,
    });
    await expect(panel.locator('.rf-scm__row')).toContainText('README.md');
    expect(errors).toEqual([]);
  });
}
