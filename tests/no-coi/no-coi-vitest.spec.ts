// Vitest on Vite 7, and Vitest 2 on its own Vite 5, without cross-origin isolation: `npm test` passes, a
// failing test fails it, both as in Node; a pool that needs threads or V8's flags ends by name.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Run, report, runsInNode, toFiles } from '../browser-unit/native-project.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const LINES = [
  'npm test',
  'npx vitest run sum --pool=forks',
  'cp broken.txt broken.test.ts && npm test',
];
const FILES = ['vitest.config.ts', 'sum.ts', 'sum.test.ts', 'packages.check.ts', 'broken.txt'];

/**
 * Test files finish in any order. Vitest 5's advice to start fewer workers follows from their start time
 * and the one CPU a program has here; a blank line stands before it.
 */
const LEFT_OUT = /^(?:$| *Isolate {2}| *at least ~)/;
const lines = (run: Run) => ({
  ...run,
  out: run.out
    .split('\n')
    .filter((line) => !LEFT_OUT.test(line))
    .sort(),
});

for (const { version, threads, refused } of [
  {
    version: 5,
    threads: true,
    refused: { vmThreads: 'v8.setFlagsFromString', vmForks: 'v8.setFlagsFromString' },
  },
  { version: 4, threads: true, refused: {} },
  // Its pool's child asks `process.memoryUsage()` for its answer after each file.
  { version: 3, threads: false, refused: { threads: 'worker_threads.Worker.postMessage.port' } },
  { version: 2, threads: false, refused: {} },
])
  test(`npm test runs Vitest ${version} as in Node`, async ({ page, baseURL }) => {
    test.setTimeout(240_000);
    const lock = `nocoi-vitest-${version}`;
    const files: Record<string, string> = registryLockFile('package-lock.json', lock);
    files['package.json'] = await readFile(
      join(root, 'tests/registry-locks', lock, 'package.json'),
      'utf8',
    );
    for (const name of FILES)
      files[name] = await readFile(join(root, 'tests/no-coi/fixtures/vitest', name), 'utf8');
    const pools = Object.keys(refused).map((pool) => `npx vitest run sum --pool=${pool}`);
    const compared = threads ? [...LINES, 'npx vitest run sum --pool=threads'] : LINES;
    const inNode = runsInNode(files, compared, baseURL);

    await page.goto('/no-coi-harness.html');
    const observed = await page.evaluate(
      async ({ root, files, lines }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            registryUrl: '/npm-registry',
          },
        });
        try {
          const project = sandbox.project({ root: '/shared' });
          for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
          const install = await project.run('npm install').completion;
          const runs = [];
          for (const line of lines) {
            const { exitCode } = await project.run(line).completion;
            const out = await project.fs.readFile('out.txt', 'utf8');
            runs.push({ exitCode, out, err: await project.fs.readFile('err.txt', 'utf8') });
          }
          return { install, runs, page: [crossOriginIsolated, typeof SharedArrayBuffer] };
        } finally {
          sandbox.dispose();
        }
      },
      { root, files, lines: [...compared, ...pools].map(toFiles) },
    );
    expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
    expect(observed.page).toEqual([false, 'undefined']);

    const native = await inNode;
    expect(native.map(({ exit }) => exit)).toEqual(threads ? [0, 0, 1, 0] : [0, 0, 1]);
    expect(native[0]?.out).toContain('Tests  3 passed (3)');
    expect(native[1]?.out).toContain('Tests  1 passed (1)');
    expect(native[2]?.out).toContain('Tests  1 failed | 3 passed (4)');
    const runs = observed.runs.map(({ exitCode, out, err }, index) =>
      report(compared[index] ?? '', exitCode, out, err, '/shared'),
    );
    expect(runs.slice(0, compared.length).map(lines)).toEqual(native.map(lines));
    for (const [index, feature] of Object.values(refused).entries()) {
      const run = runs[compared.length + index];
      expect(run?.exit).toBe(1);
      expect(run?.err.join('\n')).toContain(`Not implemented: ${feature}`);
    }
  });
