import { globalWebSocket } from '../fixtures/global-websocket.ts';
import { expect, test } from './fixtures/test.ts';

// No-COI project command: the twin of browser-unit/global-websocket. A server in another process is
// out of reach there (`net/no-coi-ws-between-processes`), and says so.
test('no-COI: the global WebSocket reaches a ws server of its process, and refuses one of another by name', async ({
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
        const run = async (line: string) => {
          const { status, exitCode, stdout, stderr } = await project.run(line).completion;
          return { status, exitCode, stdout, stderr };
        };
        const install = await run('npm install');
        if (install.exitCode !== 0) throw new Error(JSON.stringify(install));
        return {
          own: await run('node main.mjs own'),
          fails: await run('node fails.mjs own'),
          other: await run('node main.mjs other'),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files: globalWebSocket.files },
  );
  expect(observed.own).toEqual({
    status: 'exited',
    exitCode: 0,
    stdout: globalWebSocket.node.own,
    stderr: '',
  });
  // A child of its own Worker: it ends by itself once its sockets did.
  expect(observed.fails).toEqual({
    status: 'exited',
    exitCode: 0,
    stdout: globalWebSocket.node.failsOwn,
    stderr: '',
  });
  const refusal =
    'Not implemented: http.ClientRequest.upgrade (no-COI reaches no WebSocket server of another process)';
  expect(observed.other).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stdout: `error NotImplementedError ${refusal}\nclose 1006  false\n`,
    stderr: expect.stringContaining(`NotImplementedError: ${refusal}`),
  });
});
