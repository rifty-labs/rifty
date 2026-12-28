import { abortSignalTimeoutUnheld } from '../browser-unit/fixtures/abort-signal-timeout-unheld.ts';
import { runNodeOracle } from '../browser-unit/fixtures/message-port-ref-cases.ts';
import { expect, test } from './fixtures/test.ts';

test.use({ launchOptions: { args: ['--js-flags=--expose-gc'] } });

// COI twin: tests/browser-unit/abort-signal-timeout-gc.spec.ts.
test('AbortSignal.timeout: held by nothing but the API it was given to, it ends it as in Node', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { stdout, stderr } = await runNodeOracle(abortSignalTimeoutUnheld);
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ root, code }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.writeFile('/p/unheld.cjs', code);
        return await sandbox.project({ root: '/p' }).run('node unheld.cjs').completion;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), code: abortSignalTimeoutUnheld },
  );
  expect(seen.stdout.split('\n').filter(Boolean), seen.stderr + stderr).toEqual([
    'collected before true',
    ...stdout.split('\n').filter((line: string) => / \w*Error\b/.test(line)),
    'listening on ',
  ]);
});
