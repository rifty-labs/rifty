/**
 * msw 2 and 3, nock 13, 14 and 15 in the Workbench print what they print under native Node, in programs and in
 * vitest: requests they answer over a socket of their own (`node:http`, `fetch`, axios), break, let
 * through to a server of the project and to one outside, and leave alone once closed.
 */
import { expect, test } from '@playwright/test';
import { outsideServer } from '../outside-server.ts';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';

const SCENARIOS = {
  'request-mocks': [
    'node msw.mjs',
    'node nock.mjs',
    'node nock.mjs nock-13',
    'npx vitest run msw',
    'npx vitest run nock.test',
    'npx vitest run nock-13',
  ],
  // msw 3 and nock 15: they take the program's `net.Socket`.
  'socket-mocks': [
    'node msw.mjs',
    'node nock.mjs',
    'node sockets.mjs',
    'npx vitest run msw',
    'npx vitest run nock.test',
  ],
};

for (const [name, lines] of Object.entries(SCENARIOS))
  test(`msw and nock answer as in Node: ${name}`, async ({ page, baseURL }) => {
    test.setTimeout(300_000);
    const files = await projectFiles('request-mocks', `bu-${name}`);
    const outside = await outsideServer();
    try {
      const expected = await runsInNode({ ...files, 'outside.txt': outside.own }, lines, baseURL);
      const failing = 'npx vitest run msw';
      expect(expected.map(({ exit }) => exit)).toEqual(lines.map((it) => (it === failing ? 1 : 0)));
      expect(expected[0]?.out).toContain('outside /free');
      expect(expected[3]?.out).toContain('Tests  1 failed | 4 passed (5)');
      const guest = { ...files, 'outside.txt': outside.guest };
      expect(await runsInWorkbench(page, name, guest, lines)).toEqual(expected);
    } finally {
      outside.close();
    }
  });
