import { expect, test } from '@playwright/test';
import { bootProjectFiles } from './helpers/playground.ts';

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
