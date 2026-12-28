// A program without cross-origin isolation has Node's `SharedArrayBuffer`, for the memory of its own
// thread (ADR-0694): vitest with jsdom 31, whose dependency reads it as it loads, reports as in Node.
// Every composition alike: stock and the frontend-build set put it on the global by one Worker
// dispatch (`startNoCoiWorker`), owner and child realm.
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Run, report, runsInNode, toFiles } from '../browser-unit/native-project.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
/** In place, in a child process, then the test runner. */
const LINES = [
  'node memory.cjs',
  `node -e "require('child_process').spawn('node', ['memory.cjs'], { stdio: 'inherit' })"`,
  // A file at a time: a second slow load gets advice, which is timing.
  'npx vitest run page',
  'npx vitest run note',
  'npx vitest run requests',
  'cat __snapshots__/page.test.js.snap',
];
const FILES = {
  'package.json': 'tests/registry-locks/nocoi-jsdom/package.json',
  'memory.cjs': 'tests/no-coi/fixtures/shared-memory/memory.cjs',
  'note.test.js': 'tests/no-coi/fixtures/shared-memory/note.test.js',
  'vitest.config.js': 'tests/no-coi/fixtures/shared-memory/vitest.config.js',
  'page.js': 'tests/browser-unit/fixtures/jsdom/page.js',
  'page.test.js': 'tests/browser-unit/fixtures/jsdom/page.test.js',
  'requests.test.js': 'tests/browser-unit/fixtures/jsdom/requests.test.js',
};

test('SharedArrayBuffer and vitest with jsdom 31 are as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files: Record<string, string> = registryLockFile('package-lock.json', 'nocoi-jsdom');
  for (const [name, path] of Object.entries(FILES))
    files[name] = await readFile(join(root, path), 'utf8');
  const native = await runsInNode(files, LINES, baseURL);
  expect(native[2]?.out).toContain('Tests  4 passed (4)');
  expect(native[3]?.out).toContain('Tests  1 failed (1)');
  expect(native[4]?.out).toContain('Tests  6 passed (6)');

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

        // Nothing wakes this one: the page stops it, and the project goes on.
        const asleep = project.run(
          'node -e "console.log(1); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)"',
        );
        await new Promise<void>((resolve) => {
          asleep.onOutput(() => resolve());
        });
        const stopped = (await asleep.stop()).status;
        const after = await project.run('node -p 2').completion;
        const page = [crossOriginIsolated, typeof SharedArrayBuffer];
        return { install, runs, stopped, after: after.stdout, page };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, lines: LINES.map(toFiles) },
  );
  expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
  const runs = observed.runs.map(
    ({ exitCode, out, err }, index): Run =>
      report(LINES[index] ?? '', exitCode, out, err, '/shared'),
  );
  expect(runs).toEqual(native);
  expect([observed.stopped, observed.after]).toEqual(['cancelled', '2\n']);
  expect(observed.page).toEqual([false, 'undefined']);
});

const REALM_MEMORY = 'tests/no-coi/fixtures/shared-memory/realm-memory.cjs';
/** Node's lines for the probe, owner and its fork child. */
async function nodeRealmMemory(): Promise<{ owner: string; child: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'rifty-realm-memory-'));
  try {
    await copyFile(join(root, REALM_MEMORY), join(dir, 'realm-memory.cjs'));
    execFileSync(process.execPath, ['realm-memory.cjs'], { cwd: dir, stdio: 'pipe' });
    const text = (realm: string) => readFile(join(dir, `${realm}.txt`), 'utf8');
    return { owner: await text('owner'), child: await text('child') };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

for (const [name, worker] of [
  ['stock', 'packages/workbench/src/workers/no-coi-toolchain-worker.ts'],
  ['the frontend-build set', 'tests/no-coi/fixtures/no-coi-frontend-build-worker.ts'],
] as const)
  test(`${name}: a program and its fork child have SharedArrayBuffer as in Node`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const native = await nodeRealmMemory();
    await page.goto('/no-coi-harness.html');
    const observed = await page.evaluate(
      async ({ root, worker, probe }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: { workerUrl: `/@fs${root}/${worker}` },
        });
        try {
          await sandbox.fs.writeFile('/memory/realm-memory.cjs', probe);
          // The linker's launcher shim: it runs its target in the owner's realm.
          await sandbox.fs.writeFile(
            '/memory/node_modules/.bin/memory',
            "require('../../realm-memory.cjs');\n",
          );
          const run = await sandbox.toolchain.runBin({
            cwd: '/memory',
            binPath: '/memory/node_modules/.bin/memory',
            args: [],
          });
          const text = (path: string) =>
            sandbox.fs
              .readFile(path)
              .then((bytes: Uint8Array) => new TextDecoder().decode(bytes), String);
          return {
            coi: crossOriginIsolated,
            exitCode: run.exitCode,
            owner: await text('/memory/owner.txt'),
            child: await text('/memory/child.txt'),
          };
        } finally {
          sandbox.dispose();
        }
      },
      { root, worker, probe: await readFile(join(root, REALM_MEMORY), 'utf8') },
    );
    expect(observed).toEqual({ coi: false, exitCode: 0, ...native });
  });
