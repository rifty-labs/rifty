import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { hasWorkbenchClaim, trackProjectWorkers } from './embed-dev-loop.mjs';

const frame = 'iframe[title="Live preview"]';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

async function openManifest(page) {
  const files = page.getByRole('region', { name: 'Project files' });
  await button(files, 'package.json').click();
  const lines = page.locator('.monaco-editor .view-lines');
  await expect(lines).toContainText('"vite"');
  return lines;
}

async function editManifest(page, edit) {
  await (await openManifest(page)).click();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ArrowRight');
  await edit();
  await button(page, 'Save').click();
  const editor = page.getByRole('region', { name: 'Editor', exact: true });
  await expect(editor.getByRole('status')).toHaveText('Saved', { timeout: 30_000 });
}

async function failedStartup(page) {
  const alert = page.locator('main > [role=alert]');
  await expect(alert).toContainText(/exited/i, { timeout: 120_000 });
  await expect(alert.locator('pre')).toContainText(/JSON/u);
  await expect(page.locator('.xterm,iframe')).toHaveCount(0);
  await expect.poll(() => hasWorkbenchClaim(page), { timeout: 30_000 }).toBe(false);
  await button(alert, 'Edit files').click();
  // Files only: no terminal, no preview.
  await expect(page.getByRole('region', { name: 'Project files' })).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('Hello from rifty', {
    timeout: 60_000,
  });
  await expect(page.locator('.xterm,iframe')).toHaveCount(0);
  assert.equal(await hasWorkbenchClaim(page), true);
}

// Storage corrupt-input (H09): a saved manifest npm cannot read must not lock its own files away.
export async function repairSavedManifest(browser, url) {
  const page = await browser.newPage();
  const expectWorkersClosed = trackProjectWorkers(page);
  const app = page.frameLocator(frame).locator('#app');
  await page.goto(url);
  await expect(app).toHaveText('Hello from rifty', { timeout: 120_000 });
  await editManifest(page, () => page.keyboard.insertText(','));

  await button(page, 'Close project').click();
  await expectWorkersClosed();
  await button(page, 'Open project').click();
  await failedStartup(page);
  await expect(await openManifest(page)).toContainText('{,');

  await page.reload();
  await failedStartup(page);
  await expect(await openManifest(page)).toContainText('{,');
  await editManifest(page, () => page.keyboard.press('Delete'));
  await button(page, 'Restart project').click();
  await expect(app).toHaveText('Hello from rifty', { timeout: 120_000 });

  // The repair is on disk: a fresh page runs it straight away.
  await page.reload();
  await expect(app).toHaveText('Hello from rifty', { timeout: 120_000 });
  await button(page, 'Close project').click();
  await expectWorkersClosed();
  await expect.poll(() => hasWorkbenchClaim(page), { timeout: 30_000 }).toBe(false);
  await page.close();
}
