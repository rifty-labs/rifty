import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

// The lines agents type to search, in a no-COI project command.
test('no-COI project command: grep, find and xargs as GNU', async ({ page }) => {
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
      await sandbox.fs.writeFile('/p/src/a.ts', 'const a = foo(1);\nlet b;\n// TODO: bar\n');
      await sandbox.fs.writeFile('/p/node_modules/m/i.ts', 'foo(2);\n');
      const line =
        'grep -rnE "foo\\(|TODO" . --include="*.ts" --exclude-dir=node_modules; ' +
        'cat src/a.ts | grep -A1 "a\\|zz" | grep -v bar; ' +
        'find . -name node_modules -prune -o -type f -exec grep -c foo {} \\; -print; ' +
        'find . -type d -mtime +0; find . -mindepth 1 -not -path "*/node_modules*" -not -name "*.json"; ' +
        'find . -name "*.ts" -print0 | xargs -0 grep -c foo; echo 21 4 | xargs -P2 -n1 node -p "process.argv[1] * 2"';
      return await sandbox.project({ root: '/p' }).run(line).completion;
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(outcome).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stdout:
      './src/a.ts:1:const a = foo(1);\n./src/a.ts:3:// TODO: bar\n' +
      'const a = foo(1);\nlet b;\n' +
      '1\n./src/a.ts\n' +
      './src\n./src/a.ts\n' +
      './node_modules/m/i.ts:1\n./src/a.ts:1\n42\n8\n',
  });
});
