import { guestGlobalsExpected, guestGlobalsProgram } from '../fixtures/guest-globals.ts';
import { expect, test } from './fixtures/test.ts';

// No-COI project command: the twin of browser-unit/guest-globals (ADR-0634).
test('no-COI: a program sees the globals Node has', async ({ page }) => {
  const root = process.cwd().replaceAll('\\', '/');
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, program }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.writeFile('/app/package.json', '{}');
        await sandbox.fs.writeFile('/app/main.cjs', program);
        const project = sandbox.project({ root: '/app' });
        const { status, exitCode, stdout, stderr } =
          await project.run('node main.cjs no-thread').completion;
        return { status, exitCode, stdout, stderr };
      } finally {
        sandbox.dispose();
      }
    },
    { root, program: guestGlobalsProgram },
  );
  expect(observed).toEqual({
    status: 'exited',
    exitCode: 0,
    stdout: guestGlobalsExpected('no-coi'),
    stderr: '',
  });
});

test('no-COI: a global that cannot be removed stays, and programs run', async ({ page }) => {
  const root = process.cwd().replaceAll('\\', '/');
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
      toolchain: { workerUrl: `/@fs${root}/tests/no-coi/fixtures/no-coi-fixed-globals-worker.ts` },
    });
    try {
      await sandbox.fs.writeFile(
        '/app/main.cjs',
        "console.log(fixedHidden, 'fixedEmpty' in globalThis, typeof XMLHttpRequest, typeof self);",
      );
      const { exitCode, stdout, stderr } = await sandbox
        .project({ root: '/app' })
        .run('node main.cjs').completion;
      return { exitCode, stdout, stderr };
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(observed).toEqual({
    exitCode: 0,
    stdout: 'there true undefined undefined\n',
    stderr: '',
  });
});
