import { wsHandshake } from '../fixtures/ws-handshake.ts';
import { expect, test } from './fixtures/test.ts';

// No-COI project command: the twin of browser-unit/ws-handshake. A server in another process is
// out of reach there (`net/no-coi-ws-between-processes`).
test('no-COI: headers, cookies and refusals of a WebSocket handshake are as in Node', async ({
  page,
}) => {
  test.setTimeout(120_000);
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
        const install = await project.run('npm install').completion;
        if (install.exitCode !== 0) throw new Error(JSON.stringify(install));
        const { status, exitCode, stdout, stderr } =
          await project.run('node main.mjs own').completion;
        const errors: Record<string, unknown> = {};
        for (const mode of ['heard', 'fatal']) {
          const run = await project.run(`node errors.cjs ${mode}`).completion;
          errors[mode] = [run.stdout, run.exitCode];
        }
        return { status, exitCode, stdout, stderr, errors };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files: wsHandshake.files },
  );
  expect(observed).toEqual({
    status: 'exited',
    exitCode: 0,
    stdout: wsHandshake.expected,
    stderr: '',
    // Declared: a job queued before the error still runs here (compat process.md, "Work already queued").
    errors: { ...wsHandshake.errors, fatal: ['exit 1\njob server\n', 1] },
  });
});
