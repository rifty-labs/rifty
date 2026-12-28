import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

test('no-COI Git stages tracked edits under an ignored directory', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      serviceWorkerUrl: '/sw.js',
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
      await run(`git commit -qm initial && node -e "require('fs').chmodSync('src/a',0o755)"`);
      const working = await run('git status -s');
      await run('git add -u');
      return { coi: crossOriginIsolated, status, working, staged: await run('git status -s') };
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(result).toEqual({
    coi: false,
    working: ' M src/a\n',
    staged: 'M  src/a\n',
    status: 'A  .gitignore\nA  src/a\n',
  });
});
