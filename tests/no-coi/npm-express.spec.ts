import { expressTable } from '../browser-unit/fixtures/npm-express/scenario.ts';
import { test } from './fixtures/test.ts';

test('original npm installs express, serves a request and replays the lock with ci in the SDK', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(180_000);
  await expressTable(page, 'sdk', async (input) => {
    await page.goto('/no-coi-harness.html');
    return page.evaluate(
      async ({ root, origin, url, unpack }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const open = () =>
          createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            storage: { namespace: 'npm-express', persistence: 'required' },
            toolchain: {
              registryOrigin: origin,
              registryUrl: '/npm-registry',
              workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          });
        let s = await open();
        try {
          const body = new Uint8Array(await (await fetch(url)).arrayBuffer());
          await s.fs.writeFile('/ss/npm.bin', body);
          await s.fs.writeFile('/ss/unpack.cjs', unpack);
          const run = async (line: string, root = '/ss/app') => {
            const result = await s.project({ root }).run(line).completion;
            if (result.status !== 'exited' || result.exitCode !== 0)
              throw Error(JSON.stringify(result));
            return result;
          };
          await run('node unpack.cjs npm.bin npm', '/ss');
          const install = async (args: string) => {
            const command = await run(`node ../npm/bin/npm-cli.js ${args}`);
            const inspect = await run('node ../inspect.cjs');
            return { command, inspect };
          };
          const first = await install('install express');
          s.dispose();
          s = await open();
          const serve = await run('node serve.cjs');
          await s.fs.writeFile('/ss/app/node_modules/stale', 'stale');
          const ci = await install('ci');
          return { install: first, serve, ci };
        } finally {
          s.dispose();
        }
      },
      { ...input, root: process.cwd() },
    );
  });
});
