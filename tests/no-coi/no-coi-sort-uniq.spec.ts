import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

test('no-COI Workbench ranks repeated lines and sorts search results', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const outcome = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      skipServiceWorker: true,
      storage: { persistence: 'ephemeral' },
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
      },
    });
    try {
      await sandbox.fs.writeFile(
        '/p/notes.txt',
        'one\nfoo two\nthree\nfoobar\na.b(c)\nfoo two\nlast',
      );
      await sandbox.fs.writeFile('/p/src/z.ts', 'foo\n');
      await sandbox.fs.writeFile('/p/src/a.ts', 'foo\n');
      const line = 'sort notes.txt | uniq -c | sort -rn | head -3; grep -rn foo src | sort -u';
      return await sandbox.project({ root: '/p' }).run(line).completion;
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(outcome).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stderr: '',
    stdout: '      2 foo two\n      1 three\n      1 one\nsrc/a.ts:1:foo\nsrc/z.ts:1:foo\n',
  });
});
