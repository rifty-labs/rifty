/**
 * The preview panel stops saying a page has not opened once the page is there: a document that comes
 * after the panel's wait. The server holds each document until it is told, so nothing here is timed.
 */
import { type Page, expect, test } from '@playwright/test';
import {
  bootStarter,
  expectTerminalContains,
  expectViteDevServerReady,
  openShellTerminal,
  runTerminalLine,
  runTerminalLineSettled,
} from './helpers/playground.ts';

/** `/send` answers the document held last on its port, `/drop` closes its connection. */
const SERVER = `
const http = require('http');
const page = '<!doctype html><title>late</title><button onclick="this.textContent = 1">0</button>';
for (const port of [4300, 4301]) {
  let held;
  http.createServer((req, res) => {
    if (req.url === '/send') held.writeHead(200, { 'content-type': 'text/html' }).end(page);
    if (req.url === '/drop') held.destroy();
    if (req.url === '/' && req.headers.accept.includes('text/html')) held = res;
    else res.end(String(!!held));
  }).listen(port, () => console.log('UP', port));
}`;

const ask = (page: Page, port: number, path: string) =>
  page.evaluate(async (url) => (await fetch(url)).text(), `/preview/${port}${path}`);

test('a document that comes late is shown, a bridge error or another port does not count', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated - chromium only');
  test.setTimeout(180_000);
  await bootStarter(page);
  await expectViteDevServerReady(page);
  await openShellTerminal(page);
  const source = Buffer.from(SERVER).toString('base64');
  await runTerminalLineSettled(
    page,
    `node -e "require('fs').writeFileSync('late.cjs', Buffer.from('${source}', 'base64'))"`,
  );
  await runTerminalLine(page, 'node late.cjs');
  await expectTerminalContains(page, 'UP 4301', 60_000);

  const panel = page.getByTestId('preview');
  const pill = panel.locator('.rf-preview__status');
  const overlay = panel.locator('.rf-preview__overlay');
  const show = (port: number) => panel.locator('.rf-preview__switcher').selectOption(String(port));
  const frame = (port: number) => page.frameLocator(`iframe[title="Preview port ${port}"]`);
  const held = async (port: number) => {
    await expect(pill).toHaveAttribute('data-phase', 'error', { timeout: 30_000 });
    await expect(overlay).toBeVisible();
    expect(await ask(page, port, '/')).toBe('true');
  };

  // The server drops the connection: the frame gets the bridge's own error page.
  await show(4300);
  await held(4300);
  await ask(page, 4300, '/drop');
  await expect(frame(4300).locator('body')).toHaveText(/\S/u);
  // Its `load`, which the panel listens to, is over once this says so.
  await expect
    .poll(() =>
      frame(4300)
        .locator('body')
        .evaluate((body) => body.ownerDocument.readyState),
    )
    .toBe('complete');
  await expect(pill).toHaveAttribute('data-phase', 'error');

  // Reload opens it anew; then its document comes when the panel shows another port.
  await panel.getByRole('button', { name: 'Reload preview' }).click();
  await expect(pill).toHaveAttribute('data-phase', 'starting');
  await held(4300);
  await show(4301);
  await expect(pill).toHaveAttribute('data-phase', 'starting');
  await ask(page, 4300, '/send');
  await held(4301);

  await ask(page, 4301, '/send');
  await expect(pill).toHaveAttribute('data-phase', 'live');
  await expect(overlay).toHaveCount(0);
  await frame(4301).locator('button').click();
  await expect(frame(4301).locator('button')).toHaveText('1');
});
