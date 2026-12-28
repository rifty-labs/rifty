import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

test('no-COI Git stages tracked edits under an ignored directory', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      skipServiceWorker: true,
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
      },
    });
    try {
      await sandbox.fs.mkdir('/repo/src', { recursive: true });
      await sandbox.fs.writeFile('/repo/.gitignore', 'src/\n');
      await sandbox.fs.writeFile('/repo/src/a', 'one');
      const project = sandbox.project({ root: '/repo' });
      const run = async (line: string) => {
        const { exitCode, stdout, stderr } = await project.run(line).completion;
        if (exitCode !== 0) throw new Error(`${line}: ${stderr}`);
        return stdout;
      };
      await run('git init');
      await run('git add -f .gitignore src/a');
      await sandbox.fs.writeFile('/repo/src/a', 'two');
      await sandbox.fs.writeFile('/repo/src/other', 'ignored');
      await run('git add .');
      const status = await run('git status --porcelain');
      const listed = await run(
        "git ls-files -t --cached --others --exclude-standard -- ':(glob)**/a'",
      );
      return { coi: crossOriginIsolated, status, listed };
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(result).toEqual({ coi: false, listed: 'H src/a\n', status: 'A  .gitignore\nA  src/a\n' });
});
