// `npm test` = `node --test` in an Express project on no-COI: with the rifty Service Worker a process
// per file as native Node, without one a refusal that names the way out.
import { nativeRuns, nodeTestProject, plainRun } from '../fixtures/node-test-project.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const NONE = 'node --test --test-isolation=none';
const LINES = ['npm test', 'node --test --test-reporter=tap', NONE];

test('npm test = node --test reports a failing test as native Node (no-COI)', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const files = await nodeTestProject();
  const native = await nativeRuns(files, `${baseURL}/npm-registry/`, LINES);
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files, lines }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const run = async (worker: object, commands: readonly string[]) => {
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          ...worker,
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            registryUrl: '/npm-registry',
          },
        });
        try {
          const project = sandbox.project({ root: '/notes' });
          for (const [path, text] of Object.entries(files)) await project.fs.writeFile(path, text);
          const install = await project.run('npm install').completion;
          const runs = [];
          for (const command of commands) {
            const { exitCode, stdout, stderr } = await project.run(command).completion;
            runs.push({ exit: exitCode, out: stdout, err: stderr });
          }
          return { install, runs };
        } finally {
          sandbox.dispose();
        }
      };
      return {
        served: await run({ serviceWorkerUrl: '/sw.js' }, lines),
        alone: await run({ skipServiceWorker: true }, [lines[0] as string, lines[2] as string]),
      };
    },
    { root, files, lines: LINES },
  );
  const plain = (runs: typeof observed.served.runs) => runs.map((run) => plainRun(run, '/notes'));
  expect(observed.served.install, observed.served.install.stderr).toMatchObject({ exitCode: 0 });
  const served = plain(observed.served.runs);
  for (const [index, line] of LINES.entries())
    expect.soft(served[index], line).toEqual(native.runs[index]);

  const [refused, inOne] = plain(observed.alone.runs);
  // A declared gap ends an SDK command with no code.
  expect.soft(refused?.exit).toBeNull();
  expect
    .soft(refused?.err)
    .toContain(
      'NotImplementedError: Not implemented: child_process.spawn.service-worker (node --test runs each file in its own process, which needs the rifty Service Worker on this page; node --test --test-isolation=none runs all files in one)',
    );
  expect.soft(inOne, NONE).toEqual(native.runs[2]);
});

test('a program leaves no mock to the next one of its command', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const run = await page.evaluate(async (root) => {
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
      const project = sandbox.project({ root: '/mocks' });
      await project.fs.writeFile(
        'mocks.js',
        `const { mock } = require('node:test');
mock.method(require('node:path'), 'basename', () => 'mocked');
mock.timers.enable({ now: 5 });
mock.method(globalThis, 'setTimeout'); // Of the mocked one.
mock.method(require('node:timers'), 'setTimeout');
const kept = { method() {} };
mock.method(kept, 'method');
Object.freeze(kept); // Nothing puts it back: Node's process just ends.
console.log(require('node:path').basename('a/b'), Date.now());`,
      );
      await project.fs.writeFile(
        'next.js',
        `setTimeout(() => console.log(require('node:path').basename('a/b'), Date.now() > 5), 1);
require('node:timers').setTimeout(() => console.log('timers'), 20);`,
      );
      const { exitCode, stdout, stderr } = await project.run('node mocks.js && node next.js')
        .completion;
      return { exitCode, stdout, stderr };
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(run).toEqual({ exitCode: 0, stdout: 'mocked 5\nb true\ntimers\n', stderr: '' });
});
