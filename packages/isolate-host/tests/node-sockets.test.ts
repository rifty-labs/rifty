/** `net.BlockList` and `net.SocketAddress` in the isolate guest, whose bundle holds `node-sockets.js`, and `process.config`: as `node -e`. */
import { describe, expect, it } from 'vitest';
import blockListRandom from '../../../tools/node-parity-runner/cases/net/block-list-random.case.ts';
import processConfig from '../../../tools/node-parity-runner/cases/process/config.case.ts';
import { runCode } from '../src/index.ts';
import { nodeEval } from './support.ts';

describe('address classes: the isolate equals node -e', () => {
  it.each([
    ['net/block-list-random', blockListRandom],
    ['process/config', processConfig],
  ])('%s', { timeout: 60_000 }, async (_name, { code }) => {
    const node = await nodeEval(code);
    const guest = await runCode(code);
    expect({ stdout: guest.stdout, exitCode: guest.exitCode }).toEqual({
      stdout: node.stdout,
      exitCode: node.code,
    });
  });
});
