/**
 * Vite 8 compiles Less (`@import` too) and Stylus as under native Node, built and in dev. It makes the
 * Worker that does it from a function's `toString()`, in which it replaces `import(`.
 */
import { expect, test } from '@playwright/test';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';

const LINES = ['npx vite build --logLevel warn', 'cat dist/assets/*.css', 'node dev.mjs'];

test('Vite 8 builds and serves .less and .styl as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = await projectFiles('vite8-preprocessors');
  const expected = await runsInNode(files, LINES, baseURL);
  expect(expected.map(({ exit }) => exit)).toEqual([0, 0, 0]);
  expect(expected[1]?.out).toMatch(/\.card\{.*padding:6px.*\.note\{margin:10px/s);
  expect(await runsInWorkbench(page, 'vite8-preprocessors', files, LINES)).toEqual(expected);
});
