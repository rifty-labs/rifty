import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const CONFIG = 'export default { optimizeDeps: { noDiscovery: true, include: [] } };\n';
const SAVES = 24;

// The restart outlasts a second report of the same save, and Vite prints the line for each report.
test('Vite 8: one vite.config.js save is one restart', async ({ page }) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-vite-config-save',
    template: 'vite8',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/vite.config.js', CONFIG);
    await page.evaluate(async (url) => {
      const { currentProject } = await import(/* @vite-ignore */ url);
      const terminal = currentProject().terminals.open();
      const dev = { out: '', run: null as unknown };
      terminal.attach((chunk: string) => {
        dev.out += chunk;
      });
      dev.run = terminal.run('npx vite', { stdinIsTTY: true });
      Object.assign(globalThis, { viteDev: dev });
    }, sealedWorkbenchFixtureUrl);
    const output = () =>
      page.evaluate(() => (globalThis as unknown as { viteDev: { out: string } }).viteDev.out);
    const count = async (text: string) => (await output()).split(text).length - 1;
    await expect.poll(output, { timeout: 60_000 }).toContain('ready in');

    for (let save = 1; save <= SAVES; save++) {
      await writeOwnerFile(page, '/scratch/vite.config.js', `${CONFIG}// save ${save}\n`);
      await expect
        .poll(() => count('server restarted.'), { timeout: 30_000 })
        .toBeGreaterThanOrEqual(save);
    }
    expect(await count('changed, restarting server'), await output()).toBe(SAVES);
  } finally {
    await closeOwner(page);
  }
});
