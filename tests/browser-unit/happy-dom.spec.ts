/**
 * vitest with `environment: 'happy-dom'` in the Workbench reports what native Node's reports. It puts
 * its own Request, Response, Headers, fetch, URL, AbortController… on the global; its fetch and XHR
 * go through `node:http`.
 */
import { expect, test } from '@playwright/test';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';

const LINES = ['npm test -- page', 'npx vitest run --pool=threads server', 'cat __snapshots__/*'];

test('vitest with happy-dom reports as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = await projectFiles('happy-dom');
  const expected = await runsInNode(files, LINES, baseURL);
  expect(expected[0]?.out).toContain('Tests  1 failed | 1 passed (2)');
  expect(expected[1]?.out).toContain('Tests  1 failed | 4 passed (5)');
  expect(await runsInWorkbench(page, 'happy-dom', files, LINES)).toEqual(expected);
});
