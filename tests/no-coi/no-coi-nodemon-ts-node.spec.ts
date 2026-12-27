import { projectFiles } from '../browser-unit/fixtures/nodemon-project.ts';
import { expect, test } from './fixtures/test.ts';

test('project.run starts Express through installed nodemon and ts-node; restart() keeps the commands', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'required', namespace: 'nodemon-ts-node' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      });
      try {
        const project = sandbox.project({ root: '/app' });
        for (const [path, body] of Object.entries(files)) await project.fs.writeFile(path, body);
        const install = await project.run('npm install').completion;
        if (install.exitCode !== 0) throw new Error(install.stderr);
        const run = project.run('npx nodemon --exec ts-node src/index.ts');
        let out = '';
        const listening = new Promise<void>((resolve) =>
          run.onOutput(({ chunk }: { chunk: string }) => {
            out += chunk;
            if (out.includes('ts up') || out.includes('clean exit')) resolve();
          }),
        );
        await Promise.race([listening, run.completion]);
        await run.stop();
        const { status } = await run.completion;
        await sandbox.restart({ preview: { src: '' } });
        const link = `node -p "fs.readlinkSync('node_modules/.bin/ts-node')"`;
        const again = await project.run(`${link} && npx ts-node --version`).completion;
        return { out, coi: crossOriginIsolated, status, again: again.stdout };
      } finally {
        await sandbox.dispose();
      }
    },
    { root: process.cwd(), files: projectFiles() },
  );
  expect(result).toMatchObject({
    out: expect.stringContaining('ts up'),
    coi: false,
    status: 'cancelled',
    again: '../ts-node/dist/bin.js\nv10.9.2\n',
  });
});
