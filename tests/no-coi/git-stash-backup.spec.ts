import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

test('no-COI Git restores both versions from a stored stash', async ({ page }) => {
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
      await sandbox.fs.mkdir('/repo', { recursive: true });
      await sandbox.fs.writeFile('/repo/a', 'one');
      const project = sandbox.project({ root: '/repo' });
      const run = async (line: string) => {
        const { exitCode, stdout, stderr } = await project.run(line).completion;
        if (exitCode !== 0) throw new Error(`${line}: ${stderr}`);
        return stdout;
      };
      await run('git init');
      await run('git add a && git commit -m base');
      await run('echo staged > a && git add a && echo working > a');
      const oid = (await run('git stash create')).trim();
      await run(`git stash store -q -m backup ${oid.slice(0, 7)}`);
      await run('git reset --hard HEAD');
      await run(`git stash apply --quiet --index ${oid}`);
      await run('git stash drop --quiet 0');
      return {
        coi: crossOriginIsolated,
        versions: await run('git show :a && cat a'),
        list: await run('git stash list'),
      };
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(result).toEqual({ coi: false, versions: 'staged\nworking\n', list: '' });
});
