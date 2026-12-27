import { expect, test } from '@playwright/test';
import { pickStarter } from './helpers/playground.ts';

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
  const rows = palette.getByRole('button');
  await expect(rows.last()).not.toBeInViewport();
  const count = await rows.count();
  for (let i = 0; i < count; i++) await input.press('ArrowDown');
  await expect(active).toHaveText('Import workspace archive');
  // Chromium rounds scrollTop to integer pixels. At 48vh the list ends
  // 0.40625px above the bottom of the last 32px row on a 720px viewport.
  await expect(active).toBeInViewport({ ratio: 31 / 32 });
  await input.press('ArrowUp');
  await expect(active).toHaveText('Download workspace archive');
  await input.fill('no such palette entry');
  await expect(palette).toContainText('Nothing matches');
  await input.press('Enter');
  await input.press('Escape');
  await expect(opener).toBeFocused();
  await page.keyboard.press('ControlOrMeta+KeyK');
  await expect(input).toHaveValue('');
  await expect(rows.first()).toHaveAttribute('data-active', 'true');
  await input.fill('files panel');
  await active.click();
  await expect(palette).toHaveCount(0);
  await expect(page.locator('.rf-sidebar-recovery')).toBeVisible();
});
