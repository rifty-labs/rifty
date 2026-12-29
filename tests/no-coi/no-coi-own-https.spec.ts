import { ownHttps } from '../fixtures/own-https.ts';
import { expect, test } from './fixtures/test.ts';

// No-COI project command: the twin of browser-unit/own-https, without the preview.
test('no-COI: HTTPS inside a project, clients of another process and Vite, as in Node', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { files, output, dev } = ownHttps('nocoi-own-https');
  const root = process.cwd().replaceAll('\\', '/');
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files, lines }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          registryUrl: '/npm-registry',
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        for (const [path, body] of Object.entries(files))
          await sandbox.fs.writeFile(`/app/${path}`, body);
        const project = sandbox.project({ root: '/app' });
        const run = async (line: string) => {
          const { status, exitCode, stdout, stderr } = await project.run(line).completion;
          return { status, exitCode, stdout, stderr };
        };
        const install = await run('npm install');
        if (install.exitCode !== 0) throw new Error(JSON.stringify(install));
        const results: Record<string, Awaited<ReturnType<typeof run>>> = {};
        for (const line of lines) results[line] = await run(line);
        return results;
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, lines: ['node main.mjs', 'node dev.mjs'] },
  );
  expect(observed['node main.mjs']).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stdout: output,
  });
  expect(observed['node dev.mjs']).toMatchObject({ exitCode: 0, stdout: dev });
});
