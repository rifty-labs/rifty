import { expect, test } from '@playwright/test';
import {
  expectTerminalContains,
  openPresetForLane,
  runTerminalLine,
  terminalBuffer,
} from './helpers/playground.ts';

/** `node --watch` of the Express starter: an edit typed in the editor is what the preview answers next. */
test(
  'a page edit restarts a server under node --watch',
  { tag: '@registry-cold' },
  async ({ page }) => {
    test.setTimeout(300_000);
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
      timeout: 15_000,
    });
    await openPresetForLane(page, 'express-sqlite');
    await expectTerminalContains(page, 'listening on port 3210', 180_000);
    const interrupt = async () => {
      await page.locator('.rf-terminal-slot[data-active="true"] textarea').first().focus();
      await page.keyboard.press('Control+C');
    };
    await interrupt();
    await runTerminalLine(page, 'node --watch src/main.js');
    const ups = async () =>
      (await terminalBuffer(page)).split('> node --watch')[1]?.split('listening on port 3210')
        .length;
    await expect.poll(ups, { timeout: 60_000 }).toBe(2);

    const editor = page.locator('[data-testid="editor"]');
    await editor
      .locator('.view-line')
      .first()
      .click({ position: { x: 0, y: 8 } });
    const input = editor.locator('textarea.inputarea').first();
    await input.click({ force: true });
    await expect(input).toBeFocused();
    await page.keyboard.press('Control+Home');
    await page.keyboard.insertText(
      "import { createServer } from 'node:http'; createServer((_q, r) => r.end('edited')).listen(3212);\n",
    );
    const answer = (path: string) =>
      page.evaluate(async (path) => {
        const signal = AbortSignal.timeout(4_000);
        return fetch(path, { cache: 'no-store', signal }).then((r) => r.text(), String);
      }, path);
    await expect.poll(() => answer('/preview/3212/'), { timeout: 60_000 }).toBe('edited');
    await expect.poll(() => answer('/preview/3210/api/todos')).toContain('Boot Express');
    expect(await terminalBuffer(page)).toContain("Restarting 'src/main.js'");

    await interrupt();
    await expect.poll(() => terminalBuffer(page), { timeout: 30_000 }).toMatch(/>\s*$/u);
    await runTerminalLine(page, 'node src/main.js');
    await expect.poll(() => answer('/preview/3212/'), { timeout: 60_000 }).toBe('edited');
    expect(await terminalBuffer(page)).not.toContain('EADDRINUSE');
  },
);
