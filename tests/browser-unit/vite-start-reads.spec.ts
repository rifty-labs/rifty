import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';

// Each file a program's first use reads (ADR-0640) is a synchronous request, an answer of the server
// long: a start of Vite in a terminal waits for these and no other before it is ready.
for (const { template, reads } of [
  { template: 'vite', reads: ['node-assert.js'] },
  { template: 'vite8', reads: ['node-assert.js', 'node-comparisons.js'] },
] as const) {
  test(`${template}: what a start of Vite in a terminal reads before it is ready`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const asked: string[] = [];
    page.context().on('request', (request) => {
      // The runtime's own requests are `fetch`.
      const file = /\/([\w-]+\.(?:js|wasm))$/u.exec(new URL(request.url()).pathname);
      if (file && request.resourceType() === 'xhr') asked.push(file[1] as string);
    });
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: `bu-start-reads-${template}`,
      template,
      setup: 'instant',
      persistence: 'ephemeral',
    });
    try {
      asked.length = 0;
      const out = await page.evaluate(async (url) => {
        const { currentProject } = await import(/* @vite-ignore */ url);
        const terminal = currentProject().terminals.open();
        let text = '';
        const ready = new Promise<void>((resolve) => {
          terminal.attach((chunk: string) => {
            text += chunk;
            if (text.includes('ready in')) resolve();
          });
        });
        const run = terminal.run('vite', { stdinIsTTY: true });
        await Promise.race([ready, run.exited]);
        return text;
      }, sealedWorkbenchFixtureUrl);
      expect(out).toContain('ready in');
      expect([...new Set(asked)].sort()).toEqual(reads);
    } finally {
      await closeOwner(page);
    }
  });
}
