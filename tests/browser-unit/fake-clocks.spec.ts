/**
 * sinon's and vitest's fake timers around `node:http` in the Workbench, as under native Node: requests
 * to a server of the program, a kept connection, supertest; a program reads its stdin; the clock stands and the program ends.
 */
import { expect, test } from '@playwright/test';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';

const LINES = ['node sinon.mjs', 'npx vitest run', 'echo input | node stdin.mjs'];

test('http answers under the fake timers of sinon and vitest', async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const files = await projectFiles('fake-clocks');
  const expected = await runsInNode(files, LINES, baseURL);
  expect(expected.map(({ exit }) => exit)).toEqual([0, 0, 0]);
  expect(expected[0]?.out).toContain('200 GET /supertest \nclosed 0 1\nexit 0');
  expect(expected[1]?.out).toContain('Tests  2 passed (2)');
  expect(expected[2]?.out).toBe('read "input\\n" 0\n');
  expect(await runsInWorkbench(page, 'fake-clocks', files, LINES)).toEqual(expected);
});
