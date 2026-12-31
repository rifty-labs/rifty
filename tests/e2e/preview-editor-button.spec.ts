/**
 * The editor view's preview link opens what the panel shows: here an API that listens first and the
 * page of the server it starts (`node api.js` spawning a dev server), then the port the user picked.
 */
import { type Locator, type Page, expect, test } from '@playwright/test';
import {
  bootStarter,
  expectTerminalContains,
  expectViteDevServerReady,
  openShellTerminal,
  runTerminalLine,
  runTerminalLineSettled,
} from './helpers/playground.ts';

const API = 3001;
const PAGE = 5180;
const FILES = {
  'api.cjs': `const http = require('node:http');
http.createServer((req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"api":true}'))
  .listen(${API}, () => {
    console.log('API UP');
    require('node:child_process').spawn('node', ['page.cjs'], { stdio: 'inherit' });
  });`,
  'page.cjs': `require('node:http')
  .createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>page</h1>'))
  .listen(${PAGE}, () => console.log('PAGE UP'));`,
};

/** What the new tab `button` opens shows: its port's answer. */
async function opens(page: Page, button: Locator): Promise<string> {
  const [popup] = await Promise.all([page.waitForEvent('popup'), button.click()]);
  const body = popup.frameLocator('iframe').locator('body');
  await expect(body).toHaveText(/\S/u, { timeout: 15_000 });
  const text = (await body.textContent()) ?? '';
  await popup.close();
  return text.trim();
}

test('the editor’s Preview button opens the port the panel shows', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated - chromium only');
  test.setTimeout(180_000);
  await bootStarter(page);
  await expectViteDevServerReady(page);
  await page.locator('[data-action="open-palette"]').click();
  await page.getByRole('button', { name: 'Stop project', exact: true }).click();
  await expect(page.locator('.rf-livepill')).toHaveAttribute('data-state', 'stopped', {
    timeout: 60_000,
  });
  await openShellTerminal(page);
  for (const [name, text] of Object.entries(FILES)) {
    const source = Buffer.from(text).toString('base64');
    await runTerminalLineSettled(
      page,
      `node -e "require('fs').writeFileSync('${name}', Buffer.from('${source}', 'base64'))"`,
    );
  }
  await runTerminalLine(page, 'node api.cjs');
  await expectTerminalContains(page, 'PAGE UP', 60_000);

  const panel = page.getByTestId('preview');
  const switcher = panel.locator('.rf-preview__switcher');
  await expect(switcher.locator('option')).toHaveCount(2, { timeout: 15_000 });
  await expect(page.frameLocator(`iframe[title="Preview port ${PAGE}"]`).locator('h1')).toHaveText(
    'page',
    { timeout: 15_000 },
  );
  await expect(switcher).toHaveValue(String(PAGE), { timeout: 15_000 });
  const openFromEditor = async () => {
    await page.getByRole('button', { name: 'Maximize editor' }).click();
    await expect(panel).toBeHidden();
    const button = page
      .locator('.rf-process')
      .getByRole('button', { name: 'Open preview in new tab' });
    const text = await opens(page, button);
    await page.getByRole('button', { name: 'Restore editor layout' }).click();
    return text;
  };
  const own = panel.getByRole('button', { name: 'Open preview in new tab' });
  expect(await opens(page, own)).toBe('page');
  expect(await openFromEditor()).toBe('page');

  await switcher.selectOption(String(API));
  expect(await opens(page, own)).toBe('{"api":true}');
  expect(await openFromEditor()).toBe('{"api":true}');
});
