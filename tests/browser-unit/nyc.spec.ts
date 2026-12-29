/**
 * nyc measures the children of a program: it puts its own `spawn` over `ChildProcess.prototype.spawn` and
 * `process.binding('spawn_sync').spawn`. Output, table and `lcov.info` are native Node's of the same run.
 */
import { expect, test } from '@playwright/test';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';
import { ASYNC_LINES, SYNC_LINES } from './nyc.ts';

test('nyc measures a program with its children as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = await projectFiles('nyc');
  const lines = [...ASYNC_LINES, ...SYNC_LINES];
  const expected = await runsInNode(files, lines, baseURL);
  expect(expected.map(({ exit }) => exit)).toEqual([0, 0, 0, 0, 0, 1, 0, 0]);
  expect(expected[0]?.out).toMatch(/ kid\.cjs +\| +100 /);
  expect(await runsInWorkbench(page, 'nyc', files, lines)).toEqual(expected);
});
