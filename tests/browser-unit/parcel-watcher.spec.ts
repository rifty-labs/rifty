/**
 * `@parcel/watcher` in the Workbench has rifty's own binding (ADR-0730): it reports what the Linux
 * build does on the same steps, but for those declared, and `jest --watchAll` runs again for a write.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { DECLARED } from './fixtures/parcel-watcher/declared.ts';
import { runsInNode, runsInWorkbench } from './native-project.ts';

const read = (path: string) => readFile(join(process.cwd(), 'tests', path), 'utf8');

test('@parcel/watcher and jest --watchAll report as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files: Record<string, string> = {
    'package.json': await read('registry-locks/bu-jest-30/package.json'),
    ...registryLockFile('package-lock.json', 'bu-jest-30'),
  };
  for (const file of ['watcher.cjs', 'watch-jest.cjs', 'sum.js', 'sum.test.js'])
    files[file] = await read(`browser-unit/fixtures/parcel-watcher/${file}`);
  const lines = ['node watcher.cjs', 'node watch-jest.cjs'];
  const [native, nativeJest] = await runsInNode(files, lines, baseURL);
  const [watcher, jest] = await runsInWorkbench(page, 'jest-30', files, lines);

  expect(watcher?.err).toEqual(native?.err);
  expect(JSON.parse(watcher?.out ?? '')).toEqual({ ...JSON.parse(native?.out ?? ''), ...DECLARED });
  expect(nativeJest?.out).toMatch(/1 passed[\s\S]*1 failed/);
  expect(jest).toEqual(nativeJest);
});
