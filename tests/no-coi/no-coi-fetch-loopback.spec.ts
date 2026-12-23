import { loopbackClients } from '../fixtures/loopback-clients.ts';
import { expect, test } from './fixtures/test.ts';

// No-COI project command: the twin of browser-unit/fetch-loopback (ADR-0631).
test('no-COI: SDKs reach servers of the project as in Node', async ({ page }) => {
  test.setTimeout(240_000);
  const root = process.cwd().replaceAll('\\', '/');
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files }) => {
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
        return { own: await run('node main.mjs own'), other: await run('node main.mjs other') };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files: loopbackClients.files },
  );
  for (const mode of ['own', 'other'] as const)
    expect(observed[mode]).toEqual({
      status: 'exited',
      exitCode: 0,
      stdout: loopbackClients.node[mode],
      stderr: '',
    });
});
