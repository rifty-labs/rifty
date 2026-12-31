/** `fetch` with another class as the global `AbortController` (`foreign-abort-signal.ts`); Node is the oracle. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import { FOREIGN_CLASSES, foreignSignalProgram, outsideServer } from './foreign-abort-signal.ts';

// The first case builds the case Worker's bundle (`outside-redirect.test.ts`).
vi.setConfig({ testTimeout: 30_000 });

let outside: Awaited<ReturnType<typeof outsideServer>>;
beforeAll(async () => {
  outside = await outsideServer();
});
afterAll(() => outside.close());

const ROWS = `
  await row(where + ' plain', () => text(base + '/plain'));
  await row(where + ' a Request', () => text(new Request(base + '/request')));
  await row(where + ' a clone', () => text(new Request(base + '/clone').clone()));
  await row(where + ' a body', () => text(base + '/body', { method: 'POST', body: 'up' }));
  await row(where + ' a foreign signal', () => text(base + '/foreign', { signal: new Foreign().signal }));
  await row(where + ' a foreign aborted', () => text(base + '/foreign', { signal: aborted(Foreign, new Error('mine')) }));
  await row(where + ' an object', () => text(base + '/object', {
    signal: { aborted: false, addEventListener() {}, removeEventListener() {} },
  }));
  await row(where + ' aborted before', () => text(base + '/before', { signal: aborted(Native, new Error('mine')) }));
  await row(where + ' aborted before, no reason', () => text(base + '/before', { signal: aborted(Native) }));
`;

it.each(FOREIGN_CLASSES)(
  'fetch with %s as the global AbortController answers as in Node',
  async (_name, classes) => {
    const both = foreignSignalProgram(classes, outside.base, ROWS);
    const node = await runInNode(both);
    expect(node).toContain('outside plain "ok /plain"');
    expect(node).toContain('local plain "ok /plain"');
    expect(await runInRifty(both)).toEqual(node);
  },
);
