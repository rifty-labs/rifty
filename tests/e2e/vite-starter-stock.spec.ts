/**
 * The Vite starters carry no Vite config, as `npm create vite`: React added to one renders
 * (CommonJS `react` is pre-bundled), an edit is a hot update, a restart of Vite reloads the page.
 */
import { expect, test } from '@playwright/test';
import { outsideOrigin } from '../outside-origin.ts';
import {
  expectTerminalContains,
  expectViteDevServerReady,
  openShellTerminal,
  pickStarter,
  runTerminalLineSettled,
  terminalBuffer,
} from './helpers/playground.ts';

const PORT = 5174;

for (const [starter, vite] of [
  ['project-files', '7.3.6'],
  ['vite8', '8.4.1'],
] as const) {
  test(`${starter}: React added to the starter renders and hot-updates on Vite ${vite}`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated - chromium only');
    test.setTimeout(300_000);
    await page.goto('/');
    await pickStarter(page, starter);
    await expectViteDevServerReady(page, PORT, 120_000);
    await openShellTerminal(page);
    const settled = (line: string) => runTerminalLineSettled(page, line, 180_000);

    await settled('ls vite.config.* || echo NO-CONFIG');
    await expectTerminalContains(page, /\nNO-CONFIG/u);

    const base = `${outsideOrigin(new URL(page.url()).origin)}/__e2e-fixtures/starter-react/`;
    const files = [
      [`${starter}/package.json`, 'package.json'],
      [`${starter}/package-lock.json`, 'package-lock.json'],
      ['src/counter.js', 'src/counter.js'],
      ['src/label.js', 'src/label.js'],
      ['src/main.js', 'src/react-main.js'],
    ];
    await settled(
      `node -e "Promise.all(${JSON.stringify(files).replaceAll('"', "'")}.map(async ([from, to]) => require('fs').writeFileSync(to, await (await fetch('${base}' + from)).text()))).then(() => console.log('SEEDED', 1))"`,
    );
    await expectTerminalContains(page, 'SEEDED 1');
    await settled('npm install');
    await settled('ls node_modules/react-dom');
    await expectTerminalContains(page, 'client.js');
    // The running server meets React for the first time here, as after `npm install react`.
    await settled('cp src/react-main.js src/main.js');

    const frame = page.frameLocator(`iframe[title="Preview port ${PORT}"]`);
    const button = frame.locator('button');
    await expect(button).toHaveText('count 0', { timeout: 90_000 });
    // Vite reloads the page once more for the dependencies it has just met. Leave the page and come
    // back, so that reload cannot land in the middle of what follows.
    await expect
      .poll(() => terminalBuffer(page, 0), { timeout: 60_000 })
      .toMatch(/dependencies\s+optimized/u);
    const preview = page.locator(`iframe[title="Preview port ${PORT}"]`);
    const src = await preview.getAttribute('src');
    await preview.evaluate((iframe: HTMLIFrameElement) => {
      iframe.src = 'about:blank';
    });
    await expect(button).toHaveCount(0);
    await preview.evaluate((iframe: HTMLIFrameElement, url) => {
      iframe.src = url;
    }, src ?? '');
    const title = () => frame.locator('title').textContent();
    await expect.poll(title, { timeout: 30_000 }).toBe('label one');
    await expect(button).toHaveText('count 0');
    await button.click();
    await expect(button).toHaveText('count 1');

    const label = (from: string, to: string) =>
      settled(
        `node -e "const fs = require('fs'), f = 'src/label.js'; fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('label ${from}', 'label ${to}'))"`,
      );
    await label('one', 'two');
    await expect.poll(title, { timeout: 30_000 }).toBe('label two hot');
    // React's state survived: a hot update, not a reload.
    await expect(button).toHaveText('count 1');

    // Both restart the server: Vite's client waits for it in a SharedWorker and reloads the page. In a
    // tab of its own: the playground's panel loads its frame again by itself.
    const tab = await page.context().newPage();
    await tab.goto(new URL(src ?? '', page.url()).href);
    const own = tab.locator('button');
    let from = 'two';
    for (const [save, to] of [
      // Vite watches a config it has read: this restart reads it.
      ["echo 'export default {};' > vite.config.js; echo VITE_X=1 > .env", 'three'],
      ['echo // saved >> vite.config.js', 'four'],
    ] as const) {
      await expect(own).toHaveText('count 0', { timeout: 30_000 });
      await own.click();
      await settled(save);
      await expect(own, save).toHaveText('count 0', { timeout: 30_000 });
      await own.click();
      await label(from, to);
      await expect.poll(() => tab.title(), { timeout: 30_000 }).toBe(`label ${to} hot`);
      await expect(own).toHaveText('count 1');
      await tab.reload();
      from = to;
    }
  });
}
