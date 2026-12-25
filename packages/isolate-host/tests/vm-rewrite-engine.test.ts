/** `node:vm`'s `rewrite` engine in the isolate guest, whose bundle holds `vm-engine.js`: as `node -e`. */
import { describe, expect, it } from 'vitest';
import asyncContext from '../../../tools/node-parity-runner/cases/vm/rewrite-async-context.case.ts';
import frames from '../../../tools/node-parity-runner/cases/vm/rewrite-frames.case.ts';
import liveContext from '../../../tools/node-parity-runner/cases/vm/rewrite-live-context.case.ts';
import { runCode } from '../src/index.ts';
import { nodeEval } from './support.ts';

describe('vm, rewrite engine: the isolate equals node -e', () => {
  it.each([
    ['vm/rewrite-async-context', asyncContext],
    ['vm/rewrite-frames', frames],
    ['vm/rewrite-live-context', liveContext],
  ])('%s', { timeout: 60_000 }, async (_name, { code }) => {
    const node = await nodeEval(code);
    const guest = await runCode(code);
    expect({ stdout: guest.stdout, exitCode: guest.exitCode }).toEqual({
      stdout: node.stdout,
      exitCode: node.code,
    });
  });
});
