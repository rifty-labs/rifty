import { tlsPrograms } from '../fixtures/tls.ts';
import { expect, test } from './fixtures/test.ts';

// No-COI project command: the twin of browser-unit/tls.
test('no-COI: two processes speak TLS as in Node', async ({ page }) => {
  test.setTimeout(120_000);
  const root = process.cwd().replaceAll('\\', '/');
  const files: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('node-crypto.wasm')) files.push(request.url());
  });
  await page.exposeFunction('filesAsked', () => files.length);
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
        const { filesAsked } = window as unknown as { filesAsked(): Promise<number> };
        const results = [];
        for (const line of lines)
          results.push({ ...(await run(line)), read: (await filesAsked()) > 0 });
        return results;
      } finally {
        sandbox.dispose();
      }
    },
    {
      root,
      files: tlsPrograms.files,
      lines: ['node idle.cjs', 'node main.mjs', 'node refusals.mjs'],
    },
  );
  const { idle, output, refusals } = tlsPrograms;
  // The file is for whoever makes a key or a connection.
  expect(observed).toMatchObject([
    { status: 'exited', exitCode: 0, stdout: idle, read: false },
    { status: 'exited', exitCode: 0, stdout: output, read: true },
    { status: 'exited', exitCode: 0, stdout: refusals, read: true },
  ]);
});
