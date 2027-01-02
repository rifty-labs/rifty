/**
 * Every way off a dirty scratch asks first (ADR-0165 §9): a preset deep link, and
 * New from starter / opening a saved project while no project is bound (a failed
 * reopen). Real owner and OPFS; the reopen fails on a real damaged repository
 * (a `HEAD` that names itself). A clean scratch or a fresh profile never gets the dialog.
 */
import { type Page, expect, test } from '@playwright/test';
import {
  expectTerminalContains,
  openPresetForLane,
  openShellTerminal,
  pickStarter,
  presetLockQuery,
  readActiveProjectText,
  runTerminalLineSettled,
  waitForProjectIndex,
} from './helpers/playground.ts';

test.use({ viewport: { width: 1280, height: 940 } });
const OWNER_TIMEOUT = 90_000;

const dialog = (page: Page) => page.locator('.rf-dialog[role="dialog"]');
const launcher = (page: Page) => page.locator('[data-testid="launcher"]');
const scratchRow = (page: Page) => page.locator('.rf-scratch');

async function dirtyScratch(page: Page, starter: string, marker: string): Promise<void> {
  await page.goto('/');
  await pickStarter(page, starter);
  await openShellTerminal(page);
  await runTerminalLineSettled(page, `echo ${marker} > notes.txt`, 30_000);
  await expect(page.locator('[data-action="open-launcher"][data-dirty="true"]')).toBeVisible();
}

async function showProjects(page: Page): Promise<void> {
  if (!(await launcher(page).isVisible())) await page.click('[data-action="open-launcher"]');
  await expect(launcher(page)).toBeVisible();
  await page.getByRole('button', { name: /^Projects/ }).click();
}

async function expectDirtyScratch(page: Page, label: string): Promise<void> {
  await showProjects(page);
  await expect(scratchRow(page)).toContainText(`${label} scratch`);
  await expect(scratchRow(page).locator('.rf-scratch__dot')).toHaveCount(1);
}

async function saveScratchAs(page: Page, name: string): Promise<void> {
  await showProjects(page);
  await page.click('[data-action="save-scratch"]');
  await dialog(page).locator('input.rf-dialog__input').fill(name);
  await dialog(page).getByRole('button', { name: 'Save project' }).click();
  await expect(dialog(page)).toHaveCount(0, { timeout: OWNER_TIMEOUT });
  await page.locator('.rf-launcher__close').click();
}

/** Dirty `project-files` scratch whose reopen fails: the page stays unbound. */
async function failedReopen(page: Page, marker: string): Promise<void> {
  await dirtyScratch(page, 'project-files', marker);
  await runTerminalLineSettled(page, "echo 'ref: HEAD' > .git/HEAD", 30_000);
  await page.reload();
  await waitForProjectIndex(page);
  await expect(page.locator('.rf-toast', { hasText: 'Project reopen failed' })).toBeVisible({
    timeout: OWNER_TIMEOUT,
  });
  await expect(page.locator('.rf-app[data-workspace-owner="chooser"]')).toBeVisible();
}

async function pickFromLauncher(page: Page, starter: string): Promise<void> {
  await showProjects(page);
  await page.getByRole('button', { name: 'Starters', exact: true }).click();
  await page.click(`[data-preset="${starter}"]`);
}

test('a preset deep link over a dirty scratch asks; Cancel keeps its files, Discard replaces', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const marker = `deep-link-${Date.now()}`;
  await dirtyScratch(page, 'project-files', marker);

  await page.goto('/?preset=node-worker');
  await expect(dialog(page)).toContainText('Discard unsaved scratch?', { timeout: OWNER_TIMEOUT });
  await expect(dialog(page)).toContainText('a new Node worker map scratch');
  await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expectDirtyScratch(page, 'Project files');
  await openShellTerminal(page);
  expect(await readActiveProjectText(page, 'notes.txt', OWNER_TIMEOUT)).toEqual({
    exists: true,
    text: marker,
  });

  await page.goto('/?preset=node-worker');
  await expect(dialog(page)).toContainText('Discard unsaved scratch?', { timeout: OWNER_TIMEOUT });
  await dialog(page).getByRole('button', { name: 'Discard & continue' }).click();
  await expect(page.locator('[data-action="open-launcher"] .rf-chip__name')).toHaveText(
    'Node worker map scratch',
    { timeout: OWNER_TIMEOUT },
  );
  await openShellTerminal(page);
  expect(await readActiveProjectText(page, 'notes.txt', OWNER_TIMEOUT)).toEqual({
    exists: false,
    text: '',
  });
});

test('a preset deep link on a fresh profile or over a clean scratch opens without a dialog', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('/?preset=node-worker');
  await expect(page.locator('.rf-app[data-workspace-owner="workspace"]')).toBeVisible({
    timeout: OWNER_TIMEOUT,
  });
  await expect(dialog(page)).toHaveCount(0);

  await page.goto('/?preset=typescript-ls');
  await expect(page.locator('.rf-app[data-workspace-owner="workspace"]')).toBeVisible({
    timeout: OWNER_TIMEOUT,
  });
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator('[data-action="open-launcher"] .rf-chip__name')).not.toHaveText(
    'Node worker map scratch',
  );
});

test('after a failed reopen another starter asks; Cancel keeps the scratch, Save then continue saves it', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await failedReopen(page, `unbound-starter-${Date.now()}`);

  await pickFromLauncher(page, 'node-worker');
  await expect(dialog(page)).toContainText('Discard unsaved scratch?', { timeout: 10_000 });
  await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expectDirtyScratch(page, 'Project files');

  // The saved copy carries the same damaged repository, so it does not open:
  // the save stands and the page still continues to the picked starter.
  await pickFromLauncher(page, 'node-worker');
  await dialog(page).getByRole('button', { name: 'Save scratch, then continue' }).click();
  await dialog(page).locator('input.rf-dialog__input').fill('Rescued');
  await dialog(page).getByRole('button', { name: 'Save project' }).click();
  await expect(page.locator('[data-action="open-launcher"] .rf-chip__name')).toHaveText(
    'Node worker map scratch',
    { timeout: OWNER_TIMEOUT },
  );
  await expect(page.locator('.rf-app[data-workspace-owner="workspace"]')).toBeVisible();
  await showProjects(page);
  await expect(page.locator('.rf-pcard', { hasText: 'Rescued' })).toBeVisible();
  await expect(scratchRow(page).locator('.rf-scratch__dot')).toHaveCount(0);
});

test('after a failed reopen opening a saved project asks before leaving the dirty scratch', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.goto('/');
  await pickStarter(page, 'node-worker');
  await saveScratchAs(page, 'Alpha');
  await failedReopen(page, `unbound-switch-${Date.now()}`);

  await showProjects(page);
  await page.locator('.rf-pcard', { hasText: 'Alpha' }).click();
  await expect(dialog(page)).toContainText('Discard unsaved scratch?', { timeout: 10_000 });
  await expect(dialog(page)).toContainText('Alpha');
  await dialog(page).getByRole('button', { name: 'Discard & continue' }).click();
  await expect(page.locator('[data-action="open-launcher"] .rf-chip__name')).toHaveText('Alpha', {
    timeout: OWNER_TIMEOUT,
  });
  await expect(page.locator('.rf-app[data-workspace-owner="workspace"]')).toBeVisible();
});

/** A release whose files for `template` differ: the page module answers with other bytes. */
async function releaseChanges(page: Page, template: string, from: string, to: string) {
  await page.route(`**/src/templates/${template}.ts*`, async (route) => {
    const headers = { ...route.request().headers(), 'if-none-match': '' };
    const response = await route.fetch({ headers });
    const body = await response.text();
    if (!body.includes(from)) throw new Error(`${template}.ts has no ${JSON.stringify(from)}`);
    await route.fulfill({ response, body: body.replaceAll(from, to) });
  });
}

test('a dirty scratch whose own starter changed since is never replaced by re-opening that starter', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const marker = `same-starter-${Date.now()}`;
  await openPresetForLane(page, 'cli-report');
  await openShellTerminal(page);
  await runTerminalLineSettled(page, `echo ${marker} > notes.txt`, OWNER_TIMEOUT);
  await expect(page.locator('[data-action="open-launcher"][data-dirty="true"]')).toBeVisible();

  await releaseChanges(page, 'cli-report', '# CLI report', '# CLI report, next release');
  const failed = page.locator('.rf-toast[data-tone="error"]');
  await page.goto('/?preset=cli-report');
  await expect(failed).toBeVisible({ timeout: OWNER_TIMEOUT });
  await expectDirtyScratch(page, 'CLI report');
  await page.goto('/');
  await expect(failed).toContainText('Project reopen failed', { timeout: OWNER_TIMEOUT });
  await expect(failed).toHaveCount(0, { timeout: 10_000 });
  await pickFromLauncher(page, 'cli-report');
  await expect(failed).toBeVisible({ timeout: OWNER_TIMEOUT });
  await expectDirtyScratch(page, 'CLI report');

  await page.unroute('**/src/templates/cli-report.ts*');
  await page.goto('/');
  await openShellTerminal(page);
  expect(await readActiveProjectText(page, 'notes.txt', OWNER_TIMEOUT)).toEqual({
    exists: true,
    text: marker,
  });
});

test('a refused save keeps the dirty scratch and does not continue', async ({ page }) => {
  test.setTimeout(300_000);
  const marker = `refused-save-${Date.now()}`;
  await openPresetForLane(page, 'cli-report');
  await openShellTerminal(page);
  await runTerminalLineSettled(page, `echo ${marker} > notes.txt`, OWNER_TIMEOUT);
  await expect(page.locator('[data-action="open-launcher"][data-dirty="true"]')).toBeVisible();

  // The owner refuses to save a scratch whose starter changed since.
  await releaseChanges(page, 'cli-report', '# CLI report', '# CLI report, next release');
  await page.goto('/?preset=node-worker');
  await expect(dialog(page)).toContainText('Discard unsaved scratch?', { timeout: OWNER_TIMEOUT });
  await dialog(page).getByRole('button', { name: 'Save scratch, then continue' }).click();
  await dialog(page).getByRole('button', { name: 'Save project' }).click();
  await expect(page.locator('.rf-toast[data-tone="error"]')).toContainText('Save failed', {
    timeout: OWNER_TIMEOUT,
  });
  await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expectDirtyScratch(page, 'CLI report');
  await expect(page.locator('.rf-pcard[data-project]')).toHaveCount(0);

  await page.unroute('**/src/templates/cli-report.ts*');
  await page.goto('/');
  await openShellTerminal(page);
  expect(await readActiveProjectText(page, 'notes.txt', OWNER_TIMEOUT)).toEqual({
    exists: true,
    text: marker,
  });
});

test('after a failed reopen Save as project saves the scratch and says it does not open', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await failedReopen(page, `unbound-save-${Date.now()}`);
  await showProjects(page);
  await page.click('[data-action="save-scratch"]');
  await dialog(page).locator('input.rf-dialog__input').fill('Solo');
  await dialog(page).getByRole('button', { name: 'Save project' }).click();
  await expect(
    page.locator('.rf-toast', { hasText: 'Saved, but project open failed' }),
  ).toBeVisible({ timeout: OWNER_TIMEOUT });
  await expect(dialog(page)).toHaveCount(0);

  // The launcher opens by itself once the reopen has failed.
  await page.reload();
  await expect(page.locator('.rf-toast', { hasText: 'Project reopen failed' })).toBeVisible({
    timeout: OWNER_TIMEOUT,
  });
  await expect(launcher(page)).toBeVisible();
  await showProjects(page);
  await expect(page.locator('.rf-pcard', { hasText: 'Solo' })).toHaveCount(1);
  await expect(scratchRow(page)).toHaveCount(0);
});

// The lock lane refuses a cold install, so a dropped `lock=` cannot pass here.
test('a lock= link keeps its lock through Discard and through Save scratch, then continue', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await dirtyScratch(page, 'project-files', 'discarded');
  await page.goto(`/?preset=cli-report${presetLockQuery('cli-report')}`);
  await expect(dialog(page)).toContainText('Discard unsaved scratch?', { timeout: OWNER_TIMEOUT });
  await dialog(page).getByRole('button', { name: 'Discard & continue' }).click();
  await expectTerminalContains(page, /\[cli\] completed with exit code 0/u, OWNER_TIMEOUT);

  const marker = `kept-${Date.now()}`;
  await openShellTerminal(page);
  await runTerminalLineSettled(page, `echo ${marker} > notes.txt`, 30_000);
  await expect(page.locator('[data-action="open-launcher"][data-dirty="true"]')).toBeVisible();
  await page.goto(`/?preset=markdown-ssg${presetLockQuery('markdown-ssg')}`);
  await expect(dialog(page)).toContainText('Discard unsaved scratch?', { timeout: OWNER_TIMEOUT });
  await dialog(page).getByRole('button', { name: 'Save scratch, then continue' }).click();
  await dialog(page).locator('input.rf-dialog__input').fill('Kept');
  await dialog(page).getByRole('button', { name: 'Save project' }).click();
  await expect(page.locator('.rf-livepill[data-state="running"]')).toBeVisible({
    timeout: OWNER_TIMEOUT,
  });
  await expect(page).toHaveURL(/\/$/u);

  // The starter's own build writes files, so leaving it asks too.
  await expect(page.locator('[data-action="open-launcher"][data-dirty="true"]')).toBeVisible();
  await showProjects(page);
  await page.locator('.rf-pcard', { hasText: 'Kept' }).click();
  await dialog(page).getByRole('button', { name: 'Discard & continue' }).click();
  await expect(page.locator('[data-action="open-launcher"] .rf-chip__name')).toHaveText('Kept', {
    timeout: OWNER_TIMEOUT,
  });
  await openShellTerminal(page);
  expect(await readActiveProjectText(page, 'notes.txt', OWNER_TIMEOUT)).toEqual({
    exists: true,
    text: marker,
  });
});
