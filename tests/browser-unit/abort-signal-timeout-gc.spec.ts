import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { abortSignalTimeoutUnheld } from './fixtures/abort-signal-timeout-unheld.ts';
import { runNodeOracle, runOwnerCommand } from './fixtures/message-port-ref-cases.ts';

test.use({ launchOptions: { args: ['--js-flags=--expose-gc'] } });

// Node (`lib/internal/abort_controller.js`): a timeout nobody holds or hears is collected and its timer
// cleared, so a program that makes one per request keeps nothing; one somebody hears stays and fires.
test('AbortSignal.timeout: a dropped signal takes its timer along, a heard one fires', async ({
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
  const { dropped, unfollowed, left, ...exact } = seen;
  expect(exact).toEqual({ made: 100_000, heard: 3000, aborted: 1000 });
  // `gc()` takes a stale word on the stack for a reference: of 100 000 it kept 6, every time (CI, 2026-12-29).
  // A leak keeps a whole kind, the smallest here 1000 signals: the bound is half of it.
  for (const [name, timers] of Object.entries({ dropped, unfollowed, left }))
    expect(timers, name).toBeLessThan(500);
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
