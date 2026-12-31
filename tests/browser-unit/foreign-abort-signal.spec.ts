/**
 * Vitest 2.1.9 in its jsdom environment with jsdom 20.0.3 (C15): the global `AbortController` is
 * jsdom's, whose signal has no `throwIfAborted`, and a test's `fetch` goes outside. The Workbench
 * reports as native Node on the same files and lock.
 */
import { expect, test } from '@playwright/test';
import { outsideServer } from '../outside-server.ts';
import { projectFiles, runsInNode, runsInWorkbench } from './native-project.ts';

test('fetch under vitest 2 with jsdom 20 goes outside as in Node', async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const files = await projectFiles('foreign-abort-signal', 'bu-vitest-2-jsdom-20');
  const outside = await outsideServer();
  const lines = ['npx vitest run'];
  try {
    const expected = await runsInNode({ ...files, 'outside.txt': outside.own }, lines, baseURL);
    expect(expected[0]?.exit).toBe(0);
    expect(expected[0]?.out).toContain('Tests  5 passed (5)');
    const guest = { ...files, 'outside.txt': outside.guest };
    expect(await runsInWorkbench(page, 'foreign-abort-signal', guest, lines)).toEqual(expected);
  } finally {
    outside.close();
  }
});
