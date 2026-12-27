// Without isolation too `@parcel/watcher` reports what its Linux build does (ADR-0730).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DECLARED } from '../browser-unit/fixtures/parcel-watcher/declared.ts';
import { runsInNode } from '../browser-unit/native-project.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const LINES = ['node watcher.cjs', 'node watch-jest.cjs'];

test('@parcel/watcher and jest --watchAll report as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const read = (path: string) => readFile(join(root, 'tests', path), 'utf8');
  const files: Record<string, string> = {
    'package.json': await read('registry-locks/bu-jest-30/package.json'),
    ...registryLockFile('package-lock.json', 'bu-jest-30'),
  };
  for (const file of ['watcher.cjs', 'watch-jest.cjs', 'sum.js', 'sum.test.js'])
    files[file] = await read(`browser-unit/fixtures/parcel-watcher/${file}`);
  const [native, nativeJest] = await runsInNode(files, LINES, baseURL);

  await page.goto('/no-coi-harness.html');
  const [watcher, jest] = await page.evaluate(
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
        const project = sandbox.project({ root: '/watched' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const runs = [];
        for (const line of ['npm install --no-audit --no-fund', ...lines])
          runs.push(await project.run(line).completion);
        return runs.slice(1);
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, lines: LINES },
  );
  expect(watcher.exitCode, watcher.stderr).toBe(0);
  expect(JSON.parse(watcher.stdout)).toEqual({ ...JSON.parse(native?.out ?? ''), ...DECLARED });
  expect(nativeJest?.out).toMatch(/1 passed[\s\S]*1 failed/);
  expect(jest.exitCode, jest.stderr).toBe(0);
  expect(jest.stdout, jest.stderr).toBe(nativeJest?.out);
});
