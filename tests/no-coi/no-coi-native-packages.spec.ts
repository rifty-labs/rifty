// Packages with native parts, without cross-origin isolation: `npm install` goes on and names those that will
// not run, and each then refuses by its own name. Node runs the same project's ssh2 only.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const LOCK = 'nocoi-native-packages';
const LINES = [
  `node -p "typeof require('ssh2').Client"`,
  'node sharp.cjs',
  'npx cypress run',
  'npx oxlint sharp.cjs',
];

test('npm install names the packages that will not run, and they refuse by name', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const files: Record<string, string> = {
    ...registryLockFile('package-lock.json', LOCK),
    'package.json': await readFile(
      join(root, 'tests/registry-locks', LOCK, 'package.json'),
      'utf8',
    ),
    'sharp.cjs': `let sharp;
try { sharp = require('sharp'); } catch (error) { console.log(error.message); }
console.log('went on', typeof sharp);`,
  };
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
        const project = sandbox.project({ root: '/native' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const runs = [];
        for (const line of ['npm install', ...lines]) {
          const { exitCode, stdout, stderr } = await project.run(line).completion;
          runs.push({ exitCode, out: `${stdout}${stderr}` });
        }
        return { runs, isolated: crossOriginIsolated };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, lines: LINES },
  );
  expect(observed.isolated).toBe(false);
  const [install, ssh2, sharp, cypress, oxlint] = observed.runs;
  expect(install, install?.out).toMatchObject({ exitCode: 0 });
  // `cpu-features`, which ssh2 can do without, is not told of.
  expect(
    install?.out
      .match(/^npm warn .*will not run.*$/gm)
      ?.map((line) => line.replace(/^npm warn |@\d\S*/g, '')),
  ).toEqual([
    'sharp will not run on this page: @img/sharp-wasm32 shares memory with its threads, and the page is not cross-origin isolated',
    'cypress has only native builds and will not run here',
    'oxlint has only native builds and will not run here',
  ]);
  expect(ssh2).toEqual({ exitCode: 0, out: 'function\n' });
  expect(sharp).toMatchObject({ exitCode: 0 });
  expect(sharp?.out).toContain('worker_threads.Worker.shared-memory');
  expect(sharp?.out).toContain('went on undefined');
  expect(cypress).toMatchObject({ exitCode: 1 });
  expect(cypress?.out).toContain('Platform: "rifty" is not supported.');
  expect(oxlint).toMatchObject({ exitCode: 1 });
  expect(oxlint?.out).toContain('Cannot find native binding');
});
