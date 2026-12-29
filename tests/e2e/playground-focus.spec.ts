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
