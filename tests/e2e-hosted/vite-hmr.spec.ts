import { expect, test } from '@playwright/test';
import {
  expectViteDevServerReady,
  openShellTerminal,
  pickStarter,
  runTerminalLineSettled,
} from '../e2e/helpers/playground.ts';

const PORT = 5174;

// ADR-0702: Vite answers the socket of a page of `localhost`, not of a name it was not told of.
for (const [starter, vite] of [
  ['project-files', '7.3.6'],
  ['vite8', '8.4.1'],
] as const) {
  test(`Vite ${vite} without \`allowedHosts\` hot-updates its page on a deployed hostname`, async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.goto('/');
    // Vite sends an update to who is connected: a save before that is lost, in Node too.
    const connected = page.waitForEvent('console', {
      predicate: async (message) =>
        message.text() === '[vite] connected.' &&
        (await message
          .args()[0]
          ?.evaluate(() => window !== window.top)
          .catch(() => false)) === true,
      timeout: 150_000,
    });
    await pickStarter(page, starter);
    expect(new URL(page.url()).hostname).toBe('hosted.rifty.test');
    await expectViteDevServerReady(page, PORT, 120_000);
    await openShellTerminal(page);
    await connected;
    const title = page.frameLocator(`iframe[title="Preview port ${PORT}"]`).locator('title');
    const save = async (text: string) => {
      const source = `document.title = '${text}'; globalThis.saves = (globalThis.saves ?? 0) + 1; import.meta.hot.accept();`;
      await runTerminalLineSettled(page, `echo "${source}" > src/main.js`, 60_000);
      await expect.poll(() => title.textContent(), { timeout: 20_000 }).toBe(text);
    };
    await save('one');
    const saves = () => title.evaluate(() => (globalThis as { saves?: number }).saves);
    const before = Number(await saves());
    await save('two');
    // Counted on in the same page: a hot update, not a reload.
    expect(await saves()).toBe(before + 1);
  });
}
