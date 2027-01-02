import {
  NODE_RUN_ANSWER,
  NODE_RUN_PORT,
  NODE_RUN_PROBE,
  NODE_RUN_SERVER,
} from '../fixtures/node-run-server.ts';
import { expect, test } from './fixtures/test.ts';

test('no-COI: npm start through node --run serves, stop() ends it and frees the port', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, files, port, answer, probe }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const project = sandbox.project({ root: '/app' });
        for (const [path, body] of Object.entries(files)) await project.fs.writeFile(path, body);
        const run = project.run('npm start');
        let out = '';
        run.onOutput(({ chunk }: { chunk: string }) => {
          out += chunk;
        });
        const get = () =>
          fetch(`/preview/${port}/a`, { cache: 'no-store' }).then((res) => res.text(), String);
        let last = '';
        for (const end = performance.now() + 30_000; performance.now() < end; ) {
          last = await get();
          if (last === answer) break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        await run.stop();
        await run.completion;
        return { last, out, after: (await project.run(probe).completion).stdout };
      } finally {
        await sandbox.dispose();
      }
    },
    {
      root: process.cwd().replaceAll('\\', '/'),
      files: NODE_RUN_SERVER,
      port: NODE_RUN_PORT,
      answer: NODE_RUN_ANSWER,
      probe: NODE_RUN_PROBE,
    },
  );
  expect(result, result.out).toMatchObject({ last: NODE_RUN_ANSWER, after: 'ECONNREFUSED\n' });
});
