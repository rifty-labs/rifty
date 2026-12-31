/**
 * jest-environment-jsdom 30 (its jsdom 26 makes the window of a given object): a page script's
 * top-level function named as one of the window's fixed accessors (`top`, `document`, `window`,
 * `location`) runs as in Node; only `location` has a setter to get it.
 */
import { expect, test } from '@playwright/test';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';

const LINES = ['npx jest', 'cat __snapshots__/*'];

test('a page script declaring a function over a window accessor runs as in Node', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const files = await projectFiles('jest-page-declarations', 'bu-jest-30');
  const expected = await runsInNode(files, LINES, baseURL);
  expect(expected[0]?.err.at(-1)).toContain('Tests:       5 passed, 5 total');
  expect(expected[1]?.out).toContain('"top,true,true,false"');
  expect(await runsInWorkbench(page, 'jest-page-declarations', files, LINES)).toEqual(expected);
});
