/** `sass-embedded` of the exact version Angular 22.3 asks for compiles as the native one in Node. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { runsInNode, runsInWorkbench } from './native-project.ts';

const read = (path: string) => readFile(join(process.cwd(), 'tests', path), 'utf8');

test('sass-embedded 1.108.2 compiles as in Node', async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  const files = {
    'package.json': await read('registry-locks/bu-sass-embedded/package.json'),
    'compile.cjs': await read('browser-unit/fixtures/sass-embedded/compile.cjs'),
    ...registryLockFile('package-lock.json', 'bu-sass-embedded'),
  };
  const [native] = await runsInNode(files, ['node compile.cjs'], baseURL);
  expect(JSON.parse(native?.out ?? '').info).toBe('sass-embedded\t1.108.2');
  expect(await runsInWorkbench(page, 'sass-embedded', files, ['node compile.cjs'])).toEqual([
    native,
  ]);
});
