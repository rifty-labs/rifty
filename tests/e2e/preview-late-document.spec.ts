/**
 * The preview panel gives way to a page that comes after its limits, whichever ran out. The server
 * holds each answer until it is told, so nothing here is timed.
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

/**
 * `/send` answers the document held last on its port, `/drop` closes its connection. 4302 answers its
 * page to no one, the panel's probe included, until `/wake`: then to all who asked. The picture
 * in 4301's page never comes.
 */
const SERVER = `
const http = require('http');
for (const port of [4300, 4301, 4302]) {
  const page = '<!doctype html><title>late</title><button onclick="this.textContent = 1">0</button>' +
    (port === 4301 ? '<img src="/hangs">' : '');
  let held, asleep = port === 4302 && [];
  http.createServer((req, res) => {
    const html = () => res.writeHead(200, { 'content-type': 'text/html' }).end(page);
    if (req.url === '/hangs') return;
    if (req.url === '/send') held.writeHead(200, { 'content-type': 'text/html' }).end(page);
    if (req.url === '/drop') held.destroy();
    if (req.url === '/wake') asleep = asleep.forEach((answer) => answer());
    if (req.url === '/' && asleep) return asleep.push(html);
    if (req.url === '/' && port === 4302) return html();
    if (req.url === '/' && req.headers['sec-fetch-mode'] === 'navigate') held = res;
    else res.end(String(!!held));
  }).listen(port, () => console.log('UP', port));
}`;

const ask = (page: Page, port: number, path: string) =>
  page.evaluate(async (url) => (await fetch(url)).text(), `/preview/${port}${path}`);

test('a page that comes after the panel’s limits is shown, one of another port does not count', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated - chromium only');
  test.setTimeout(180_000);
  // The clock's reading alone: the page's 90 s limit is a difference of two of them.
  await page.addInitScript(() => {
    const now = Date.now;
    Object.assign(globalThis, { ahead: 0 });
    Date.now = () => now() + (globalThis as unknown as { ahead: number }).ahead;
  });
  await bootStarter(page);
  await expectViteDevServerReady(page);
  await openShellTerminal(page);
  const source = Buffer.from(SERVER).toString('base64');
  await runTerminalLineSettled(
    page,
    `node -e "require('fs').writeFileSync('late.cjs', Buffer.from('${source}', 'base64'))"`,
  );
  await runTerminalLine(page, 'node late.cjs');
  await expectTerminalContains(page, 'UP 4302', 60_000);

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

  // The server drops the connection: the frame gets the bridge's own page, which says why.
  await show(4300);
  await held(4300);
  // A selected port has an address even while its document is still pending.
  await page.getByRole('button', { name: 'Maximize editor' }).click();
  const detached = page.getByRole('button', { name: 'Open preview in new tab' });
  await expect(detached).toBeEnabled();
  await expect(detached).toContainText(':4300');
  await page.getByRole('button', { name: 'Restore editor layout' }).click();
  await ask(page, 4300, '/drop');
  await expect(overlay).toHaveCount(0);
  await expect(frame(4300).locator('body')).toHaveText(/\S/u);

  // Reload opens it anew. Its document comes when the panel already waits for another port, which
  // answers not even the probe, so the frame is still the old one.
  await panel.getByRole('button', { name: 'Reload preview' }).click();
  await expect(pill).toHaveAttribute('data-phase', 'starting');
  await held(4300);
  await show(4302);
  await expect(pill).toHaveAttribute('data-phase', 'starting');
  await ask(page, 4300, '/send');
  const late = frame(4302).locator('button');
  await expect(late).toHaveText('0');
  // Its `load`, which the panel listens to, is over once this says so.
  await expect.poll(() => late.evaluate((node) => node.ownerDocument.readyState)).toBe('complete');
  await expect(pill).toHaveAttribute('data-phase', 'starting');

  // That port was announced once, when it listened: no other news comes when it answers at last.
  await page.evaluate(() => Object.assign(globalThis, { ahead: 90_000 }));
  await expect(pill).toHaveAttribute('data-phase', 'unreachable', { timeout: 15_000 });
  await ask(page, 4302, '/wake');
  await expect(pill).toHaveAttribute('data-phase', 'live', { timeout: 15_000 });
  await expect(overlay).toHaveCount(0);

  await show(4301);
  await expect(pill).toHaveAttribute('data-phase', 'starting');
  await held(4301);
  // The page is there and its picture still loads: that is enough.
  await ask(page, 4301, '/send');
  await expect(pill).toHaveAttribute('data-phase', 'live');
  await expect(overlay).toHaveCount(0);
  const button = frame(4301).locator('button');
  await button.click();
  await expect(button).toHaveText('1');
  expect(await button.evaluate((node) => node.ownerDocument.readyState)).toBe('interactive');
});
