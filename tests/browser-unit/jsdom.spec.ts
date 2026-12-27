/**
 * DOM tests in the Workbench report what native Node's report: vitest with `environment: 'jsdom'`
 * (React and Testing Library, a page with a script of its own, a server beside it and requests to it,
 * failed tests), jest-environment-jsdom.
 * jsdom 30 and later makes its window of `vm.createContext(vm.constants.DONT_CONTEXTIFY)`.
 */
import { expect, test } from '@playwright/test';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';

const LINES = [
  'npm test -- form',
  'npx vitest run --pool=threads page',
  'npx vitest run requests',
  'npx jest',
  'cat __snapshots__/*',
];

test('vitest and jest with jsdom report as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = await projectFiles('jsdom');
  const expected = await runsInNode(files, LINES, baseURL);
  expect(expected[0]?.out).toContain('Tests  2 failed | 2 passed (4)');
  expect(expected[2]?.out).toContain('Tests  6 passed (6)');
  expect(expected[3]?.err.at(-1)).toContain('Tests:       1 failed, 1 passed, 2 total');
  expect(await runsInWorkbench(page, 'jsdom', files, LINES)).toEqual(expected);
});
