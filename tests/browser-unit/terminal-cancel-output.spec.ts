import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  sourceWorkerAssets,
} from './fixtures.ts';

test('Ctrl-C while a command loads leaves its redirect empty and the terminal usable', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'cancel-output',
    template: 'hidden-empty',
    // Holds the request of one command's module.
    workerAssets: await sourceWorkerAssets(page),
  });
  try {
    // The owner waits for physical settlement. Release the real module after the PTY took ^C.
    const term = await page.evaluateHandle(async (url) => {
      const fixture = await import(/* @vite-ignore */ url);
      return fixture.currentProject().terminals.open();
    }, sealedWorkbenchFixtureUrl);
    await page.route(/\/commands\/_pgrep\.ts\b/u, async (route) => {
      await term.evaluate((terminal) => terminal.write('\x03'));
      await route.continue();
    });
    const result = await term.evaluate(async (terminal) => {
      let out = '';
      terminal.attach((chunk: string) => {
        out += chunk;
      });
      const run = terminal.run('pgrep 2>log', { stdinIsTTY: true });
      const exit = await run.exited;
      await run.close();
      const next = terminal.run('echo "$?"; cat log; echo OK >log; cat log');
      const resumed = await next.exited;
      await next.close();
      await terminal.close();
      return { exit, resumed, out: out.replaceAll('\r', '') };
    });
    expect(result).toEqual({
      exit: { code: null, signal: 'SIGINT' },
      resumed: { code: 0, signal: null },
      out: '^C130\nOK\n',
    });
  } finally {
    await closeOwner(page);
  }
});
