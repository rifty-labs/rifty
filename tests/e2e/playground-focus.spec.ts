import { type Locator, expect, test } from '@playwright/test';
import { bootProjectFiles } from './helpers/playground.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'The workbench requires cross-origin isolation');
  test.setTimeout(120_000);
});

test('the active file is distinct from its parent, which keeps keyboard control after toggling', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const folder = page.getByRole('treeitem', { name: /^src\b/ });
  const reveal = folder.getByRole('button', { name: 'Reveal src/main.js in Files' });
  const box = (row: Locator) => row.evaluate((el) => el.getBoundingClientRect().left);
  const fill = (row: Locator) => row.evaluate((el) => getComputedStyle(el).backgroundColor);
  const selected = await fill(reveal);
  expect.soft(selected).not.toBe('rgba(0, 0, 0, 0)');
  expect.soft(await fill(folder)).not.toBe(selected);
  const glyph = await box(reveal.locator('.rf-file-glyph'));
  await folder.locator('.rf-row__name').click();
  await expect(folder).toHaveAttribute('aria-expanded', 'true');
  const child = page.getByRole('treeitem', { name: /^main\.js/ });
  expect.soft(await box(child.locator('.rf-file-glyph'))).toBeCloseTo(glyph, 0);
  expect.soft(await fill(child)).toBe(selected);
  await expect(folder).toBeFocused({ timeout: 1500 });
  await page.keyboard.press('Enter');
  await expect(reveal).toBeVisible();
  await expect(folder).toBeFocused();
  await reveal.press('Enter');
  await expect(child).toBeFocused();
});

test('search exposes its keyboard shortcut on a laptop with room beside the name', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await bootProjectFiles(page);
  const search = page.locator('[data-action=open-palette]');
  await expect(search.locator('.rf-kbd')).toBeVisible({ timeout: 1200 });
  await expect(search).toContainText(/Ctrl K|⌘ K/);
});

test('the Projects search marks what Enter will open and separates it from saved state', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.locator('[data-action=open-launcher]').click();
  const picker = page.getByTestId('launcher');
  await picker.getByRole('button', { name: /^Projects/ }).click();
  await expect(picker.getByRole('searchbox')).toBeFocused();
  const scratch = picker.locator('.rf-scratch');
  const mark = () => scratch.evaluate((row) => getComputedStyle(row).boxShadow);
  expect.soft(await mark()).toContain('rgb(199, 240, 90)');
  await picker.getByRole('button', { name: 'Save as project' }).focus();
  expect(await mark()).not.toContain('rgb(199, 240, 90)');
});

test('manual Split shows all four files at once at 720px and retains normal code size', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const editor = page.getByTestId('editor');
  const lines = editor.locator('.view-lines').first();
  await expect(lines).toBeVisible({ timeout: 60000 });
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  await expect.soft(lines).toHaveCSS('font-size', '14px', { timeout: 1500 });
  const strip = page.getByRole('tablist', { name: 'Open editors' });
  const tabs = strip.getByRole('tab');
  const within = () =>
    tabs.evaluateAll((elements) =>
      elements.every((tab) => {
        const text = tab.querySelector('.rf-tab__label');
        const row = tab.getBoundingClientRect();
        const region = tab.parentElement!.getBoundingClientRect();
        return (
          text &&
          text.scrollWidth <= text.clientWidth + 1 &&
          row.top >= region.top &&
          row.bottom <= region.bottom + 1
        );
      }),
    );
  await expect(tabs).toHaveCount(4);
  await expect.poll(within, { timeout: 1500 }).toBe(true);
  for (const tab of await tabs.all()) {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect.poll(within).toBe(true);
  }
  await expect(page.getByRole('combobox', { name: 'Switch editor' })).toBeInViewport();
  await expect(page.getByTestId('preview')).toBeInViewport();
  await expect(page.getByTestId('terminal')).toBeInViewport();
});

test('opening a file does not preselect all textual matches before the first cursor move', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const editor = page.getByTestId('editor');
  const input = editor.locator('textarea.inputarea').first();
  await page.getByRole('treeitem', { name: /README\.md/ }).click();
  const readme = page.getByRole('tab', { name: /README\.md/ });
  await expect(readme).toHaveAttribute('aria-selected', 'true');
  await editor.locator('.view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('Sample text\nSample text\n');
  await page.keyboard.press('Control+Home');
  const matches = editor.locator('.wordHighlightText');
  await expect(matches.first()).toBeVisible();
  await page.getByRole('tab', { name: /^main\.js/ }).click();
  await readme.click();
  await input.focus();
  await expect(matches.first()).toBeAttached();
  await expect(matches.first()).toBeHidden({ timeout: 1200 });
  await page.keyboard.press('ArrowRight');
  await expect(matches.first()).toBeVisible();
});

test('search shows literal matches in the launcher and the command palette', async ({ page }) => {
  await bootProjectFiles(page);
  await page.locator('[data-action=open-launcher]').click();
  const launcher = page.getByTestId('launcher');
  const search = launcher.getByRole('searchbox');
  await search.fill('  eXpReSs  ');
  const item = launcher.locator('[data-preset=express-sqlite]');
  await expect(item).toBeVisible();
  await expect.soft(item.locator('mark')).toHaveText(['Express', 'Express'], { timeout: 1200 });
  await search.fill('+ SQLite');
  await expect.soft(item.locator('mark')).toHaveText('+ SQLite', { timeout: 1200 });
  await search.fill('');
  await expect(item.locator('mark')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  const palette = page.getByTestId('command-palette');
  const cmd = palette.getByRole('textbox');
  await cmd.fill('ExPrEsS');
  await expect.soft(palette.locator('mark')).toHaveText(['Express', 'Express'], { timeout: 1200 });
  await cmd.fill('main.js');
  const file = palette.getByRole('button', { name: /main\.js/ }).first();
  await expect.soft(file.locator('mark')).toHaveText(['main.js', 'main.js'], { timeout: 1200 });
  await cmd.fill('[');
  await expect(palette.locator('mark')).toHaveCount(0);
});

test('a clicked folder has a focus outline distinct from the current file', async ({ page }) => {
  await bootProjectFiles(page);
  const src = page.getByRole('treeitem', { name: /^src\b/ });
  await src.locator('.rf-row__name').click();
  await expect(src).toBeFocused();
  await expect(src).toHaveCSS('outline-style', 'solid', { timeout: 1200 });
  await expect(page.getByRole('treeitem', { name: /^main\.js/ })).toHaveCSS(
    'outline-style',
    'none',
  );
});

test('a laptop header uses spare width to explain the search scope', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-livepill')).toContainText('LIVE', { timeout: 60_000 });
  const search = page.locator('[data-action=open-palette]');
  expect(await search.innerText()).toContain('Search workspace');
  expect(await search.innerText()).toMatch(/Ctrl K|⌘ K/);
  const name = page.locator('.rf-chip__name');
  expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test('a narrow split leaves a full row for the tabs and indents wrapped imports', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  const lines = page.getByTestId('editor').locator('.view-line');
  await expect(lines.first()).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const tabs = page.getByRole('tablist', { name: 'Open editors' }).getByRole('tab');
  await expect(tabs).toHaveCount(4);
  await expect
    .configure({ soft: true })
    .poll(
      () =>
        tabs.evaluateAll(
          (rows) => new Set(rows.map((row) => row.getBoundingClientRect().top)).size,
        ),
      { timeout: 1500 },
    )
    .toBe(1);
  const path = lines.filter({ hasText: './project-summary.js' });
  await expect.soft(path).toHaveText(/^\s+'\.\/project-summary\.js'/, { timeout: 1500 });
});

test('the narrow tab list stays with the files and leaves each preview tool reachable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 760 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: 'Split editor and preview' }).click();
  const preview = page.getByTestId('preview');
  await expect(preview.locator('[data-phase=live]')).toBeVisible({ timeout: 60_000 });
  const list = page.getByRole('tablist', { name: 'Open editors' });
  const switcher = page.getByRole('combobox', { name: 'Switch editor' });
  const code = page.getByTestId('editor').locator('.view-lines').first();
  await expect(code).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const spacing = await code.evaluate((el) => getComputedStyle(el).letterSpacing);
  expect.soft(spacing === 'normal' || Number.parseFloat(spacing) >= -0.5).toBe(true);
  for (const width of [720, 760, 799]) {
    await page.setViewportSize({ width, height: 760 });
    const tabs = (await list.boundingBox())!;
    const picker = (await switcher.boundingBox())!;
    expect.soft(picker.y).toBeGreaterThanOrEqual(tabs.y);
    expect.soft(picker.y + picker.height).toBeLessThanOrEqual(tabs.y + tabs.height);
    expect.soft(picker.x).toBeGreaterThanOrEqual(tabs.x + tabs.width);
    const host = preview.locator('.rf-preview__host');
    expect(await host.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    for (const name of ['Reload preview', 'Copy preview URL', 'Open preview in new tab']) {
      await preview.getByRole('button', { name }).click({ trial: true });
    }
  }
});

test('a single pane with room for search keeps its text prompt beside the files button', async ({
  page,
}) => {
  await page.setViewportSize({ width: 620, height: 760 });
  await bootProjectFiles(page);
  const search = page.locator('.rf-cmdbar');
  expect(await search.innerText()).toContain('Search workspace');
  await search.click();
  await expect(page.getByTestId('command-palette').getByRole('textbox')).toBeFocused();
});
