/**
 * Another class as the global `AbortController` (C15), and a `fetch` to a host outside: Vitest 2.1.9
 * in its jsdom environment with jsdom 20.0.3 (whose signal has no `throwIfAborted`), and a program
 * with abort-controller 3.0.0 (no `reason`) aborting at the head and in the body. The Workbench
 * reports as native Node on the same files and lock.
 */
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { outsideOrigin } from '../outside-origin.ts';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';

test('fetch under a foreign AbortController goes outside as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = await projectFiles('foreign-abort-signal', 'bu-vitest-2-jsdom-20');
  const server = createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    if (req.url === '/hang') return;
    if (req.url === '/half') return void res.write('first');
    res.end(`outside ${req.url}`);
  });
  await once(server.listen(0), 'listening');
  const own = `http://localhost:${(server.address() as AddressInfo).port}`;
  const lines = ['npx vitest run', 'node abort.mjs'];
  try {
    const expected = await runsInNode({ ...files, 'outside.txt': own }, lines, baseURL);
    expect(expected.map(({ exit }) => exit)).toEqual([0, 0]);
    expect(expected[0]?.out).toContain('Tests  5 passed (5)');
    expect(expected[1]?.out).toContain('aborted at the head, no reason rejects undefined');
    const guest = { ...files, 'outside.txt': outsideOrigin(own) };
    expect(await runsInWorkbench(page, 'foreign-abort-signal', guest, lines)).toEqual(expected);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
