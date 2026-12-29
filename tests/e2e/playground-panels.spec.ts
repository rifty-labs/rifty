import { expect, test } from '@playwright/test';
import { bootProjectFiles } from './helpers/playground.ts';

test('a laptop header keeps search in place through the first edit', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await bootProjectFiles(page);
  const search = page.locator('[data-action=open-palette]');
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  const before = await search.boundingBox();
  await page.getByTestId('editor').locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('// edited\n');
  await expect(page.getByRole('button', { name: 'Save scratch project' })).toBeVisible();
  expect.soft(await search.boundingBox()).toEqual(before);
  const title = page.locator('.rf-chip__name');
  expect.soft(await title.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test('narrow Split keeps the server beside the selected shell and returns space to short consoles', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeAttached({
    timeout: 60_000,
  });
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const add = page.getByRole('button', { name: 'New terminal', exact: true });
  const tabs = page.getByRole('tablist', { name: 'Console tabs' });
  const server = tabs.getByRole('tab', { name: 'Terminal', exact: true });
  const shell = tabs.getByRole('tab', { name: 'Shell 1', exact: true });
  await add.click();
  await expect.soft(add).toHaveText('New terminal', { useInnerText: true, timeout: 900 });
  for (let i = 0; i < 3; i++) await add.click();
  const picker = page.getByRole('combobox', { name: 'Switch terminal' });
  await picker.selectOption({ label: 'Shell 1' });
  await expect.soft(picker.locator('..')).toContainText('All 5 terminals', {
    useInnerText: true,
    timeout: 900,
  });
  await expect(shell).toHaveAttribute('aria-selected', 'true');
  const row = page.getByTestId('terminal').locator('.xterm-rows > div').first();
  await expect(row).toBeVisible();
  expect
    .soft(await row.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize)))
    .toBeGreaterThanOrEqual(12);
  await expect.soft(server).toBeInViewport({ ratio: 0.99, timeout: 900 });
  await expect(shell).toBeInViewport({ ratio: 0.99 });
  const help = page.locator('.rf-terminal-slot[data-active=true] summary');
  await expect(help).toHaveAccessibleName('Shell input help');
  await help.click();
  await expect(page.locator('.rf-terminal-modehint[open]')).toContainText('Ctrl+C');
  await page.keyboard.press('Escape');
  const handle = page.getByRole('separator', { name: 'Resize console and preview' });
  await handle.press('Home');
  const consolePanel = page.getByTestId('terminal-panel');
  expect((await consolePanel.locator('.rf-console__head').boundingBox())!.height).toBeLessThan(45);
  await expect(shell).toBeInViewport({ ratio: 0.99 });
  await picker.selectOption({ label: 'Terminal' });
  await expect(server).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('terminal')).toBeInViewport();
});

test('switching a single pane keeps code and the running page at the same top edge', async ({
  page,
}) => {
  await page.setViewportSize({ width: 620, height: 720 });
  await bootProjectFiles(page);
  await expect(page.getByRole('button', { name: 'Open preview in new tab' })).toBeEnabled({
    timeout: 60_000,
  });
  const editor = page.getByTestId('editor');
  const preview = page.getByTestId('preview').locator('iframe');
  const top = (await editor.boundingBox())!.y;
  await page.getByRole('button', { name: 'Show preview', exact: true }).click();
  await expect(preview).toBeVisible();
  expect.soft((await preview.boundingBox())!.y).toEqual(top);
  await page.getByRole('button', { name: 'Show editor', exact: true }).click();
  expect((await editor.boundingBox())!.y).toEqual(top);
});

test('the first frame of a window resize already gives the editor its new column', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await bootProjectFiles(page);
  await expect(page.getByTestId('preview').locator('iframe')).toBeVisible({ timeout: 60_000 });
  const editor = page.locator('.rf-editorslot');
  await expect.poll(() => editor.evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(500);
  for (const width of [800, 620, 1024]) {
    const first = await editor.evaluateHandle((el) => ({
      frame: new Promise<number>((resolve) => {
        window.addEventListener(
          'resize',
          () => requestAnimationFrame(() => resolve(el.clientWidth)),
          {
            once: true,
          },
        );
      }),
    }));
    await page.setViewportSize({ width, height: 768 });
    const beforePaint = await first.evaluate((sample) => sample.frame);
    await first.dispose();
    const settled = await editor.evaluate(
      (el) =>
        new Promise<number>((resolve) => requestAnimationFrame(() => resolve(el.clientWidth))),
    );
    expect.soft(beforePaint, `${width}px`).toBe(settled);
  }
});

test('the active file always has a discoverable close button before hover', async ({ page }) => {
  await bootProjectFiles(page);
  await page.evaluate(() => document.fonts.ready);
  const active = page.locator('.rf-tab[aria-selected="true"]');
  const close = active.getByRole('button', { name: /^Close / });
  await page.mouse.move(0, 0);
  for (const width of [1024, 800, 620, 490, 390]) {
    await page.setViewportSize({ width, height: 768 });
    await expect.soft(close).toHaveCSS('opacity', '1', { timeout: 800 });
    // Read both edges together: a resize can move the entire tab between browser calls.
    const [end, start] = await close.evaluate(
      (button) =>
        [
          button.closest('[role=tab]')!.querySelector('.rf-tab__label')!.getBoundingClientRect()
            .right,
          button.getBoundingClientRect().left,
        ] as const,
    );
    expect.soft(start, `${width}px`).toBeGreaterThanOrEqual(end);
  }
  await page.setViewportSize({ width: 1024, height: 768 });
  await active.focus();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await close.press('Enter');
  await expect(page.getByRole('tab', { name: /^main\.js/ })).toHaveCount(0);
});

test('Git aligns actions beneath mixed paths and keeps Discard separate in the narrow sidebar', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  for (const file of ['main.js', 'project-summary.js']) {
    await page.getByRole('tab', { name: file }).click();
    await page.getByTestId('editor').locator('.view-line').first().click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.insertText('// updated\n');
  }
  await page.getByRole('tab', { name: 'GIT', exact: true }).click();
  await page.getByRole('button', { name: 'Stage src/main.js', exact: true }).click();
  const unstage = page.getByRole('button', { name: 'Unstage src/main.js', exact: true });
  const stage = page.getByRole('button', { name: 'Stage src/project-summary.js', exact: true });
  const discard = page.getByRole('button', { name: 'Discard src/project-summary.js' });
  await expect(unstage).toBeVisible({ timeout: 30000 });
  await expect(stage).toBeVisible({ timeout: 30000 });
  const short = page.locator('.rf-scm__path').filter({ hasText: 'src/main.js' });
  for (const narrow of [false, true]) {
    if (narrow) await page.getByRole('separator', { name: 'Resize sidebar' }).press('Home');
    const file = (await short.boundingBox())!;
    const undo = (await unstage.boundingBox())!;
    const first = (await stage.boundingBox())!;
    const last = (await discard.boundingBox())!;
    expect.soft(undo.y).toBeGreaterThan(file.y + file.height);
    expect.soft(undo.x).toBe(first.x);
    expect.soft(last.x - first.x - first.width).toBeGreaterThanOrEqual(12);
    await expect.soft(discard).toBeInViewport({ ratio: 0.99 });
  }
});
