import { type Locator, expect, test } from '@playwright/test';
import { bootProjectFiles } from './helpers/playground.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'The workbench requires cross-origin isolation');
  test.setTimeout(120_000);
});

function bounds(locator: Locator) {
  return locator.evaluate((node) => {
    const { top, bottom, left, right, height } = node.getBoundingClientRect();
    return { top, bottom, left, right, height, center: top + height / 2 };
  });
}

test('compact chooser aligns the title and shows the first server starter above the footer', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 768 });
  await page.goto('/');
  const heading = page.getByRole('heading', { name: 'Open a playground' });
  await expect(heading).toBeVisible({ timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
  const brand = page.locator('.rf-launcher__veil > .rf-brand');
  expect(Math.abs((await bounds(heading)).center - (await bounds(brand)).center)).toBeLessThan(3);
  const row = page.locator('[data-preset=express-sqlite]');
  await expect(row).toBeInViewport({ ratio: 0.99 });
  expect((await bounds(row)).bottom).toBeLessThanOrEqual(
    (await bounds(page.locator('.rf-launcher__footer'))).top,
  );
});

test('compact storage always states the risk and the command search stays on one line', async ({
  page,
}) => {
  await bootProjectFiles(page);
  const badge = page.locator('[data-storage-badge]');
  await expect(badge).toBeVisible();
  const heading = page.locator('.rf-cmdbar__hint');
  for (const width of [1200, 1081, 620, 390, 320]) {
    await page.setViewportSize({ width, height: 768 });
    if (width > 1080) expect((await bounds(heading)).height).toBeLessThan(20);
    await expect
      .poll(() => badge.evaluate((el) => (el as HTMLElement).innerText))
      .toMatch(/may be cleared|persistent|unknown/i);
    await expect
      .poll(() => badge.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
  }
});

test('compact pane controls mark the visible surface and keep Split in the same group', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  await expect(page.locator('.rf-preview__status[data-phase=live]')).toBeVisible({
    timeout: 60_000,
  });
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const group = page.getByRole('group', { name: 'Workspace view', exact: true });
  const code = group.getByRole('button', { name: 'Show editor' });
  const preview = group.getByRole('button', { name: 'Show preview' });
  const split = group.getByRole('button', { name: 'Split editor and preview' });
  await expect(code).toHaveAttribute('aria-pressed', 'true');
  await expect(preview).toHaveAttribute('aria-pressed', 'false');
  await expect(split).toBeInViewport();
  await preview.click();
  await expect(code).toHaveAttribute('aria-pressed', 'false');
  await expect(preview).toHaveAttribute('aria-pressed', 'true');
  await split.click();
  await expect(page.getByTestId('editor')).toBeInViewport();
  await expect(page.getByTestId('preview')).toBeInViewport();
});

test('setup shows the key as optional in the same place as the required field labels', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.getByRole('button', { name: '+chat', exact: true }).click();
  const chat = page.getByTestId('ai-panel');
  await chat.getByRole('button', { name: 'Set up model' }).click();
  const key = chat.getByText('Optional', { exact: true });
  await expect(key).toBeVisible();
  expect((await bounds(key)).right).toBeCloseTo(
    (await bounds(chat.getByText('Required', { exact: true }).first())).right,
    0,
  );
  await expect(chat.getByLabel('API key (optional)', { exact: true })).toBeEditable();
});

test('shell help opens next to its trigger and leaves terminal output readable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await bootProjectFiles(page);
  const help = page.getByTestId('terminal-mode-hint').first();
  const summary = help.locator('summary');
  await summary.click();
  const body = help.locator('.rf-terminal-modehint__body');
  await expect(body).toBeInViewport({ ratio: 0.99 });
  expect((await bounds(body)).bottom).toBeLessThanOrEqual((await bounds(summary)).top);
  expect((await bounds(body)).right).toBeCloseTo((await bounds(summary)).right, 0);
  await summary.press('Escape');
  await expect(body).toBeHidden();
});

test('the selected port stays legible next to preview actions at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await bootProjectFiles(page);
  await page.getByRole('button', { name: 'Show preview', exact: true }).click();
  const server = page.locator('.rf-preview__host');
  await expect(server).toContainText(':5174', { timeout: 60_000 });
  await expect
    .poll(() => server.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  await expect(page.getByRole('button', { name: 'Show editor', exact: true })).toBeInViewport({
    ratio: 0.99,
  });
});
