/** `node:vm`'s `host` engine in the isolate guest, whose bundle holds `vm-engine.js`: as `node -e`. */
import { describe, expect, it } from 'vitest';
import asyncContext from '../../../tools/node-parity-runner/cases/vm/host-async-context.case.ts';
import frames from '../../../tools/node-parity-runner/cases/vm/host-frames.case.ts';
import liveContext from '../../../tools/node-parity-runner/cases/vm/host-live-context.case.ts';
import { runCode } from '../src/index.ts';
import { nodeEval } from './support.ts';

describe('vm, host engine: the isolate equals node -e', () => {
  it.each([
    ['vm/host-async-context', asyncContext],
    ['vm/host-frames', frames],
    ['vm/host-live-context', liveContext],
    // No command line reaches a guest, so nor does `--experimental-vm-modules`.
    [
      'vm.Module',
      { code: "console.log(Object.keys(require('vm')).filter((name) => /Module/.test(name)))" },
    ],
  ])('%s', { timeout: 60_000 }, async (_name, { code }) => {
    const node = await nodeEval(code);
    const guest = await runCode(code);
    expect({ stdout: guest.stdout, exitCode: guest.exitCode }).toEqual({
      stdout: node.stdout,
      exitCode: node.code,
    });
  });
});
