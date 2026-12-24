import { expect, test } from '@playwright/test';
import { GIT_PROGRAM, GIT_PROGRAM_OUTPUT } from '../fixtures/git-program.ts';
import {
  SCRIPT_RUNNER_FILES,
  nodeScriptRunnerOutput,
} from '../fixtures/script-runner-acceptance.ts';

// No-COI project command: the same script-runner guest; `sh` is the toolchain Worker's
// shell, `node` children are no-COI child Workers over the SW (ADR-0595). The run passes
// no env: the guest gets the login env (its PATH), as the Node oracle's has one.
test('no-COI: a script runner guest runs sh -c with PATH bins as Node does', async ({ page }) => {
  test.setTimeout(120_000);
  const expected = nodeScriptRunnerOutput();
  const root = process.cwd().replaceAll('\\', '/');
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const base = '/script-runner';
      try {
        for (const [path, body] of Object.entries(files)) {
          const dir = `${base}/${path}`.slice(0, `${base}/${path}`.lastIndexOf('/'));
          await sandbox.fs.mkdir(dir, { recursive: true });
          await sandbox.fs.writeFile(`${base}/${path}`, body);
        }
        const outcome = await sandbox.project({ root: base }).run('node runner.cjs').completion;
        return {
          status: outcome.status,
          exitCode: outcome.exitCode,
          stdout: outcome.stdout,
          error: outcome.error?.message ?? null,
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files: SCRIPT_RUNNER_FILES },
  );
  expect(observed).toEqual({ status: 'exited', exitCode: 0, stdout: expected, error: null });
});

test('no-COI: a program runs git and cat as programs, as Node does', async ({ page }) => {
  test.setTimeout(120_000);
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
        await sandbox.fs.mkdir('/git-program', { recursive: true });
        await sandbox.fs.writeFile('/git-program/note one.txt', 'note\n');
        await sandbox.fs.writeFile('/git-program/program.cjs', program);
        const { status, exitCode, stdout, stderr } = await sandbox
          .project({ root: '/git-program' })
          .run('node program.cjs').completion;
        return { status, exitCode, stdout, stderr };
      } finally {
        sandbox.dispose();
      }
    },
    { root, program: GIT_PROGRAM },
  );
  expect(observed).toEqual({
    status: 'exited',
    exitCode: 0,
    stdout: GIT_PROGRAM_OUTPUT,
    stderr: '',
  });
});
