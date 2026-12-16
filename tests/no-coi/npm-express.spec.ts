import { expressTable } from '../browser-unit/fixtures/npm-express/scenario.ts';
import { test } from './fixtures/test.ts';

test('original npm installs express, serves a request and replays the lock with ci in the SDK', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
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
          const ready = await s.project({ root: '/ss' }).run('node unpack.cjs npm.bin npm')
            .completion;
          if (ready.exitCode !== 0) throw Error(ready.stderr);
          const run = (line: string) => s.project({ root: '/ss/app' }).run(line).completion;
          const install = async (args: string) => {
            const command = await run(`node ../npm/bin/npm-cli.js ${args}`);
            if (command.status !== 'exited' || command.exitCode !== 0)
              throw Error(JSON.stringify(command));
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
