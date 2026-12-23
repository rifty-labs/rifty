import { expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  expectViteDevServerReady,
  openShellTerminal,
  runTerminalLineSettled,
  terminalBuffer,
} from './helpers/playground.ts';

/** Longer than one `fs.watch` interval (250 ms): a second report of the same save has arrived. */
const SECOND_REPORT_MS = 400;

test('Vite: one save is one hot update, one config save is one restart', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated - chromium only');
  test.setTimeout(240_000);
  await bootProjectFiles(page);
  await expectViteDevServerReady(page, 5174, 90_000);
  const body = page.frameLocator('iframe[title="Preview port 5174"]').locator('body');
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

  await openShellTerminal(page);
  for (let save = 1; save <= 15; save++) {
    await runTerminalLineSettled(page, `echo "// save ${save}" >> src/main.js`);
    await expect.poll(updates, { timeout: 15_000 }).toBeGreaterThanOrEqual(save);
    await page.waitForTimeout(SECOND_REPORT_MS);
    expect(await updates(), `hot updates after save ${save}`).toBe(save);
  }

  const lines = async (pattern: RegExp) =>
    (await terminalBuffer(page, 0)).split('\n').filter((line) => pattern.test(line));
  for (let save = 1; save <= 4; save++) {
    await runTerminalLineSettled(page, `echo "// save ${save}" >> vite.config.js`);
    await expect
      .poll(async () => (await lines(/server restarted\./u)).length, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(save);
    await page.waitForTimeout(SECOND_REPORT_MS);
    const restarts = await lines(/vite\.config\.js changed, restarting server/u);
    expect(restarts, `restarts after config save ${save}`).toHaveLength(save);
    expect(restarts.join('\n')).not.toMatch(/\(x\d+\)/u);
  }
});
