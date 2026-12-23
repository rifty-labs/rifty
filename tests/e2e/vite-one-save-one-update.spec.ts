import { expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  expectViteDevServerReady,
  openShellTerminal,
  runTerminalLineSettled,
} from './helpers/playground.ts';

test('Vite: one save is one hot update', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated - chromium only');
  test.setTimeout(180_000);
  await bootProjectFiles(page);
  await expectViteDevServerReady(page, 5174, 90_000);
  const preview = page.frameLocator('iframe[title="Preview port 5174"]');
  await expect(preview.locator('script[data-rifty-ws-bridge]')).toHaveCount(1, { timeout: 30_000 });
  const body = preview.locator('body');
  await expect
    .poll(() => body.evaluate(() => Reflect.get(globalThis, '__riftyWsBridgeOpen')), {
      timeout: 30_000,
    })
    .toBe(true);
  await body.evaluate(() => {
    const updates: unknown[] = [];
    Reflect.set(globalThis, '__updates', updates);
    globalThis.addEventListener('rifty:ws:message', (event) => {
      const detail = JSON.stringify((event as CustomEvent<unknown>).detail);
      if (detail.includes('js-update')) updates.push(detail);
    });
  });
  const updates = () =>
    body.evaluate(() => (Reflect.get(globalThis, '__updates') as unknown[]).length);

  // README.md, in the root: Vite watches the root long after its files, src just after its own.
  // Counted after the last save: a second report of an earlier one, up to 250 ms late, is in by then.
  await openShellTerminal(page);
  await runTerminalLineSettled(page, `echo 'import "../README.md?raw";' >> src/main.js`);
  await expect.poll(updates, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  for (let save = 1; save <= 15; save++) {
    await runTerminalLineSettled(page, `echo "save ${save}" >> README.md`);
    await expect.poll(updates, { timeout: 15_000 }).toBeGreaterThanOrEqual(1 + save);
  }
  expect(await updates(), 'hot updates after 16 saves').toBe(16);
});
