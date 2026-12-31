import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { abortSignalTimeoutUnheld } from './fixtures/abort-signal-timeout-unheld.ts';
import { runNodeOracle, runOwnerCommand } from './fixtures/message-port-ref-cases.ts';

test.use({ launchOptions: { args: ['--js-flags=--expose-gc'] } });

// Node (`lib/internal/abort_controller.js`): a timeout nobody holds or hears is collected and its timer
// cleared, so a program that makes one per request keeps nothing; one somebody hears stays and fires.
// G18 PROBE (not for the PR): 30 repeats on the runner, each reading printed.
for (let repeat = 0; repeat < 30; repeat++)
  test(`AbortSignal.timeout: a dropped signal takes its timer along, a heard one fires (G18 probe ${repeat})`, async ({
    page,
  }) => {
    const root = process.cwd().replaceAll('\\', '/');
    const workerUrl = `/@fs${root}/tests/browser-unit/fixtures/abort-signal-timeout-gc-worker.ts`;
    await page.goto('/unit-harness.html');
    const seen = await page.evaluate(
      (url) =>
        new Promise<Record<string, unknown>>((resolve) => {
          const worker = new Worker(url, { type: 'module' });
          worker.onmessage = ({ data }) => resolve(data);
          worker.onerror = ({ message }) => resolve({ error: message });
        }),
      workerUrl,
    );
    console.log(`G18-READING ${JSON.stringify({ repeat, ...seen })}`);
    expect(seen).toEqual({
      made: 100_000,
      dropped: 0,
      unfollowed: 0,
      heard: 3000,
      aborted: 1000,
      left: 0,
    });
  });

test('AbortSignal.timeout: held by nothing but the API it was given to, it ends it as in Node', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { stdout, stderr } = await runNodeOracle(abortSignalTimeoutUnheld);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-abort-signal-timeout-gc',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    await writeOwnerFile(page, '/scratch/unheld.cjs', abortSignalTimeoutUnheld);
    const guest = await runOwnerCommand(page, 'node unheld.cjs', 60_000);
    const lines = guest.out.replaceAll('\r', '').split('\n').filter(Boolean);
    expect(lines, stderr).toEqual([
      'collected before true',
      ...stdout.split('\n').filter((line) => / \w*Error\b/.test(line)),
      'listening on ',
    ]);
  } finally {
    await closeOwner(page);
  }
});
