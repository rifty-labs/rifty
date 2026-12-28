/**
 * msw 2, nock 13 and nock 14 in the Workbench print what they print under native Node, in programs and in
 * vitest: requests they answer over a socket of their own (`node:http`, `fetch`, axios), break, let
 * through to a server of the project and to one outside, and leave alone once closed.
 */
import { expect, test } from '@playwright/test';
import { outsideServer } from '../outside-server.ts';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';

const LINES = [
  'node msw.mjs',
  'node nock.mjs',
  'node nock.mjs nock-13',
  'npx vitest run msw',
  'npx vitest run nock.test',
  'npx vitest run nock-13',
];

test('msw and nock answer as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = await projectFiles('request-mocks');
  const outside = await outsideServer();
  try {
    const expected = await runsInNode({ ...files, 'outside.txt': outside.own }, LINES, baseURL);
    expect(expected.map(({ exit }) => exit)).toEqual([0, 0, 0, 1, 0, 0]);
    expect(expected[0]?.out).toContain('outside /free');
    expect(expected[3]?.out).toContain('Tests  1 failed | 4 passed (5)');
    const guest = { ...files, 'outside.txt': outside.guest };
    expect(await runsInWorkbench(page, 'request-mocks', guest, LINES)).toEqual(expected);
  } finally {
    outside.close();
  }
});
