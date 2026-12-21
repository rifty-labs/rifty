import { describe, expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import program from './finished-web-stream.ts';

const NODE = `chunk x
readable read cb 1 ["undef"]
readable closed cb 1 ["undef"]
readable errored cb 1 ["Error:bad"]
readable cancelled cb 1 ["undef"]
writable closed cb 1 ["undef"]
writable aborted cb 1 ["Error:gone"]
transform chunk t
transform readable cb 1 ["undef"]
transform writable cb 1 ["undef"]
promise undefined
promise rejected perr
`;

describe('stream.finished over a web stream', () => {
  it(
    'matches Node state and arguments with the known nextTick order',
    { timeout: 60_000 },
    async () => {
      expect(await runInNode(program)).toBe(NODE);
      // runtime-js/next-tick-order-as-node. A tick in a promise job runs before
      // the async iterator resumes. Keep that difference visible and exact.
      const [chunk, callback, ...tail] = NODE.split('\n');
      expect(await runInRifty(program)).toBe([callback, chunk, ...tail].join('\n'));
    },
  );
});
