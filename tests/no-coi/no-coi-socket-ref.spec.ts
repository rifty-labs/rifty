import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from './fixtures/test.ts';

const PROGRAM = fileURLToPath(new URL('../fixtures/socket-ref.cjs', import.meta.url));

// The no-COI twin of browser-unit/socket-ref.
test("no-COI: socket.unref() lets a program end before another process's server answers", async ({
  page,
}) => {
  const node = execFileSync(process.execPath, [PROGRAM], { encoding: 'utf8', env: {} });
  await page.goto('/no-coi-harness.html');
  const end = await page.evaluate(
    async ({ root, program }) => {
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
        await sandbox.fs.writeFile('/app/socket-ref.cjs', program);
        const { exitCode, stdout, stderr } = await sandbox
          .project({ root: '/app' })
          .run('node socket-ref.cjs').completion;
        return { exitCode, stdout, stderr };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), program: readFileSync(PROGRAM, 'utf8') },
  );
  expect(end).toEqual({ exitCode: 0, stdout: node, stderr: '' });
});
