/**
 * H07: a server that takes 5 s over every page is shown on its first answer, after Reload too. The
 * server's own clock makes it slow; the test waits for what the server sees, never for a time.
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
 * Port 4310 answers each `/` 5 s after it came, one that came before `/arm` never: the panel asks a
 * port it does not show too. After `/arm`, `/until` tells whether the frame asked for the page
 * (`accept: text/html`) within one more render after the first answer, and how soon.
 */
const SERVER = `
const http = require('http');
let armed;
const done = (told) => {
  if (armed.told) return;
  armed.told = JSON.stringify(told);
  for (const res of armed.waiting) res.end(armed.told);
};
http.createServer((req, res) => {
  if (req.url === '/arm') {
    armed = { first: 0, told: '', waiting: [] };
    return res.end('armed');
  }
  if (req.url === '/until') return armed.told ? res.end(armed.told) : armed.waiting.push(res);
  if (req.url !== '/') return res.writeHead(404).end();
  if (!armed) return;
  if (armed.first && (req.headers.accept || '').includes('text/html'))
    done({ page: true, after: Date.now() - armed.first });
  setTimeout(() => {
    res.writeHead(200, { 'content-type': 'text/html' })
      .end('<!doctype html><title>slow</title><p>rendered in 5 s</p>');
    if (armed.first) return;
    armed.first = Date.now();
    setTimeout(() => done({ page: false }), 5000);
  }, 5000);
}).listen(4310, () => console.log('UP', 4310));`;

const ask = (page: Page, path: string) =>
  page.evaluate(async (url) => (await fetch(url)).text(), `/preview/4310${path}`);

test('a server that renders every page in 5 s is shown on its first answer, after Reload too', async ({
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
    `node -e "require('fs').writeFileSync('slow.cjs', Buffer.from('${source}', 'base64'))"`,
  );
  await runTerminalLine(page, 'node slow.cjs');
  await expectTerminalContains(page, 'UP 4310', 60_000);

  const panel = page.getByTestId('preview');
  const pill = panel.locator('.rf-preview__status');
  const text = page.frameLocator('iframe[title="Preview port 4310"]').locator('p');
  const shownOnFirstAnswer = async () => {
    const told = JSON.parse(await ask(page, '/until')) as { page: boolean; after?: number };
    // The panel asks for the page once the first answer is in, not on the answer to a later probe.
    expect(told).toEqual({ page: true, after: expect.any(Number) });
    // The page's own GET takes the server's 5 s: 6× that.
    await expect(pill).toHaveAttribute('data-phase', 'live', { timeout: 30_000 });
    await expect(text).toHaveText('rendered in 5 s');
  };

  expect(await ask(page, '/arm')).toBe('armed');
  await panel.locator('.rf-preview__switcher').selectOption('4310');
  await shownOnFirstAnswer();

  expect(await ask(page, '/arm')).toBe('armed');
  await panel.getByRole('button', { name: 'Reload preview' }).click();
  await shownOnFirstAnswer();
});
