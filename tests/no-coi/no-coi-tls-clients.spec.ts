import { serveRegistry, tlsClients } from '../fixtures/tls-clients.ts';
import { expect, test } from './fixtures/test.ts';

// No-COI project command: the twin of browser-unit/tls-clients, but for yarn.
test('no-COI: request with strictSSL takes an https answer as in Node', async ({ page }) => {
  test.setTimeout(240_000);
  const root = process.cwd().replaceAll('\\', '/');
  await serveRegistry(page);
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files, line }) => {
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
        return await run(line);
      } finally {
        sandbox.dispose();
      }
    },
    { root, files: tlsClients.files, line: tlsClients.request.line },
  );
  const stdout = tlsClients.request.output;
  expect(observed).toEqual({ status: 'exited', exitCode: 0, stdout, stderr: '' });
});
