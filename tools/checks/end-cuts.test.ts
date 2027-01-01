import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ASKS,
  STATE,
  STEPS,
  bareReads,
  callsIn,
  checkAsks,
  checkState,
  checkSteps,
  reader,
  scanState,
} from './end-cuts.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const read = reader(repo);

describe('check:end-cuts', () => {
  it('holds on this tree, each exception with its reason', () => {
    expect([...checkState(scanState(repo)), ...checkAsks(read), ...checkSteps(read)]).toEqual([]);
    for (const [file, , why] of [...STATE, ...ASKS])
      expect({ file, why: why !== '' }).toEqual({ file, why: true });
  });

  it('sees a read of the bare state, not its mention in a comment nor a question', () => {
    for (const [code, count] of [
      ['if (process._exiting) return;', 1],
      ['if (isNodeProcessExiting(owner)) return;', 1],
      ['if (readNodeProcessTerminal(owner) !== null) return;', 1],
      ['const outcome = endByUncaughtError(error);', 1],
      ['return exitStateOf(process)?.exiting === true;', 1],
      ['// process._exiting', 0],
      ['if (isActiveProcessExiting()) return;', 0],
      ['if (processEndTakes(owner, frame)) return;', 0],
    ] as const)
      expect({ code, count: bareReads(code) }).toEqual({ code, count });
  });

  it('refuses a seventh place: a reader, a step, a step unasked, a question gone', () => {
    const counts = scanState(repo);
    counts.set('packages/net/src/new-queue.ts', 1);
    expect(checkState(counts)).toHaveLength(1);

    const scope = 'packages/workbench/src/workers/no-coi-invocation-scope.ts';
    const edited =
      (file: string, from: string, to: string) =>
      (asked: string): string | undefined => {
        const source = read(asked);
        if (asked !== file) return source;
        expect(source).toContain(from);
        return source?.replace(from, to);
      };
    const step = edited(
      scope,
      '    closeSockets();\n',
      '    closeSockets();\n    closeWorkers();\n',
    );
    expect(checkSteps(step)).toEqual([expect.stringContaining('`closeWorkers`')]);
    expect(checkSteps(edited(scope, '    closeHeldPorts();\n', ''))).toEqual([
      expect.stringContaining('`closeHeldPorts` is listed but not called'),
    ]);

    const ports = 'packages/runtime-js/src/internal/message-port-ref.ts';
    const unasked = edited(ports, ' || !endTakes(record.frame)', '');
    expect(checkAsks(unasked)).toEqual([expect.stringContaining(ports)]);
    expect(
      checkSteps(
        read,
        STEPS,
        ASKS.filter(([file]) => file !== ports),
      ),
    ).toHaveLength(1);
  });

  it('reads the calls of a block, comments aside', () => {
    expect([
      ...callsIn('a.b?.c(x); if (d()) e?.(); // f()\n for (const g of h.values()) g();'),
    ]).toEqual(['b.c', 'd', 'e', 'h.values', 'g']);
  });
});
