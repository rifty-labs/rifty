import { expect, test } from '@playwright/test';
import { bootProjectFiles, pickStarter } from './helpers/playground.ts';

test('the palette opens on whole rows and Page Down selects the first hidden command or file', async ({
  page,
}) => {
  await bootProjectFiles(page);
  await page.keyboard.press('ControlOrMeta+KeyK');
  const palette = page.getByTestId('command-palette');
  const list = palette.locator('.rf-palette__list');
  await expect(palette.getByRole('textbox')).toBeFocused();
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height] of [
    [1440, 900],
    [620, 720],
    [800, 720],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    const cut = await list.evaluate((el) => {
      const bottom = el.getBoundingClientRect().bottom;
      return Array.from(el.querySelectorAll('.rf-palette__item')).some((item) => {
        const row = item.getBoundingClientRect();
        return row.top < bottom - 1 && row.bottom > bottom + 1;
      });
    });
    expect.soft(cut, `${width} × ${height}`).toBe(false);
  }
  const next = await list.evaluate((el) => {
    const bottom = el.getBoundingClientRect().bottom;
    return Array.from(el.querySelectorAll<HTMLButtonElement>('.rf-palette__item:enabled')).find(
      (item) => item.getBoundingClientRect().top >= bottom,
    )?.innerText;
  });
  expect(next).toBeTruthy();
  await page.keyboard.press('PageDown');
  const active = list.locator('button[data-active=true]');
  await expect(active).toBeInViewport({ ratio: 0.99 });
  expect(await active.innerText()).toBe(next);
});

test('Ctrl+K scrolls the active command, restores focus and reopens unfiltered', async ({
  page,
}) => {
  await page.goto('/');
  await pickStarter(page, 'project-files');
  const opener = page.locator('[data-action="open-palette"]');
  const palette = page.getByTestId('command-palette');
  const input = palette.locator('input');
  const active = palette.locator('button[data-active=true]');
  await opener.focus();
  await page.keyboard.press('ControlOrMeta+KeyK');
  await expect(input).toBeFocused();
  const rows = palette.getByRole('button').and(palette.locator('.rf-palette__item'));
  await expect(rows.last()).not.toBeInViewport();
  const count = await rows.count();
  for (let i = 0; i < count; i++) await input.press('ArrowDown');
  await expect(active).toHaveText('Import workspace archive');
  // Chromium rounds scrollTop to integer pixels. At 48vh the list ends
  // 0.40625px above the bottom of the last 32px row on a 720px viewport.
  await expect(active).toBeInViewport({ ratio: 31 / 32 });
  await input.press('ArrowUp');
  await expect(active).toHaveText('Export archive');
  // The previous name remains searchable after the visible action is renamed.
  await input.fill('Download workspace archive');
  await expect(active).toHaveText('Export archive');
  await input.fill('export');
  await expect(active.locator('mark')).toHaveText('Export');
  await input.fill('no such palette entry');
  await expect(palette).toContainText('Nothing matches');
  await input.press('Enter');
  await input.press('Escape');
  await expect(opener).toBeFocused();
  await page.keyboard.press('ControlOrMeta+KeyK');
  await expect(input).toHaveValue('');
  await expect(rows.first()).toHaveAttribute('data-active', 'true');
  await input.press('Shift+Tab');
  await expect(rows.and(palette.locator(':enabled')).last()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
  // The final section can have no available action while the server runs.
  await input.fill('import');
  await expect(palette.getByRole('button', { name: 'Import workspace archive' })).toBeDisabled();
  await input.press('Shift+Tab');
  await expect(palette.getByRole('button', { name: /TypeScript sandbox/ })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
  await input.fill('files panel');
  await active.click();
  await expect(palette).toHaveCount(0);
  await expect(page.locator('.rf-sidebar-recovery')).toBeVisible();
});
