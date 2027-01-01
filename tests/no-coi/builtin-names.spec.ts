import { spawnSync } from 'node:child_process';
import { nodeBuiltinNamesProgram } from '../fixtures/node-builtin-names.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

// ADR-0623 over the builtins of a no-COI SDK program. COI twin: tests/browser-unit/builtin-names.spec.ts.
test("every builtin of a program links Node's names", async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const run = (files: Record<string, string>, command: string) =>
    page.evaluate(
      async ({ root, files, command }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          storage: { persistence: 'ephemeral' },
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          for (const [name, text] of Object.entries(files))
            await sandbox.fs.writeFile(`/names/${name}`, text);
          const { stdout, stderr, exitCode } = await sandbox
            .project({ root: '/names' })
            .run(command).completion;
          return { stdout, stderr, exitCode };
        } finally {
          sandbox.dispose();
        }
      },
      { root, files, command },
    );
  const listed = await run(
    { 'list.cjs': "console.log(JSON.stringify(require('module').builtinModules));" },
    'node list.cjs',
  );
  expect(listed).toMatchObject({ stderr: '', exitCode: 0 });
  const modules = (JSON.parse(listed.stdout) as string[]).map((id) => id.replace(/^node:/u, ''));
  const names = await run(
    {
      ...nodeBuiltinNamesProgram(modules),
      'print.mjs': "import { differ } from './main.mjs';\nconsole.log(JSON.stringify({ differ }));",
    },
    'node print.mjs',
  );
  expect(names).toMatchObject({ stderr: '', exitCode: 0 });
  const { differ } = JSON.parse(names.stdout);
  expect(differ).toEqual([]);
});

// A bundler renames a function that shares its name with another of the Worker.
test("the timers' functions have Node's names and lengths", async ({ page }) => {
  const source = `for (const name of ['setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate'])
  console.log([globalThis[name].name, globalThis[name].length, globalThis[name] === require('timers')[name]].join(' '));`;
  const node = spawnSync(process.execPath, ['-e', source], { encoding: 'utf8' });
  await page.goto('/no-coi-harness.html');
  const stdout = await page.evaluate(
    async ({ root, source }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        storage: { persistence: 'ephemeral' },
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.writeFile('/names/main.cjs', source);
        return (await sandbox.project({ root: '/names' }).run('node main.cjs').completion).stdout;
      } finally {
        sandbox.dispose();
      }
    },
    { root, source },
  );
  expect(stdout).toBe(node.stdout);
});
