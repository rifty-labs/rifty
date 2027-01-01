/**
 * Stall at the network boundary under another class as the global `AbortController`
 * (`foreign-abort-signal.ts`): a server that answers nothing, or one piece of its body, and the
 * caller's abort. The request's own signal is the foreign one; the abort ends the request, the body,
 * and the connection, as in Node.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';
import { FOREIGN_CLASSES, foreignSignalProgram, outsideServer } from './foreign-abort-signal.ts';

vi.setConfig({ testTimeout: 30_000 });

let outside: Awaited<ReturnType<typeof outsideServer>>;
beforeAll(async () => {
  outside = await outsideServer();
});
afterAll(() => outside.close());

// The Request is held: Node too loses an abort through one collected before it (undici holds it weakly).
const ROWS = `
  const controller = new Native();
  const request = new Request(base + '/half', { signal: controller.signal });
  await row(where + ' aborted at the head', () => atHead(base));
  await row(where + ' aborted in the body', () => {
    const own = new Native();
    return inBody(own, base + '/half', { signal: own.signal });
  });
  await row(where + ' timeout in the body', () => text(base + '/half', { signal: NativeSignal.timeout(1000) }));
  await row(where + ' a Request aborted in the body', () => inBody(controller, request));
  console.log(where, 'signal of the Request aborted', request.signal.aborted);
`;

/** Its stdout and what the outside server saw of each request's end. */
async function run(on: (both: ParityCase) => Promise<string>, both: ParityCase) {
  outside.closed.length = 0;
  const out = await on(both);
  await vi.waitFor(() => expect(outside.closed).toHaveLength(4), { timeout: 10_000 });
  return { out, outside: [...outside.closed].sort() };
}

it.each(FOREIGN_CLASSES)(
  'an abort with %s as the global AbortController ends a stalled fetch as in Node',
  async (_name, classes) => {
    // `timeout in the body` holds the loop for its `AbortSignal.timeout(1000)` alone: its cap is twice that.
    const both = { ...foreignSignalProgram(classes, outside.base, ROWS), drainCapMs: 2_000 };
    const node = await run((c) => runInNode(c), both);
    expect(node.outside).toEqual([
      '/half closed false',
      '/half closed false',
      '/half closed false',
      '/hang closed false',
    ]);
    expect(await run((c) => runInRifty(c), both)).toEqual(node);
  },
);
