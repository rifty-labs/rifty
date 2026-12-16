/** PR #486's in-process sample. Live Node, with the isolate's independently
 * measured tick-order and inspect exceptions. */
import { describe, expect, it } from 'vitest';
import { cells, runNode } from '../../../../packages/isolate-host/tests/exit-differential-cells.ts';
import ticks from '../../../../packages/isolate-host/tests/streams-before-exit-ticks.json' with {
  type: 'json',
};
import {
  batchCode,
  beforeExitPrograms,
} from '../../../../packages/isolate-host/tests/streams-before-exit.ts';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';

/** Under the runner's 1 s drain cap: a program takes 14 one-millisecond timers. */
const PER_RUN = 24;
const AT_EXIT = [
  'stream:exit:flowing/read',
  'stream:exit:readable/pushEnd',
  'stream:exit:readable/resumePushEnd',
  'stream:exit:bufferedRead/read',
  'stream:exit:bufferedPaused/resumeEnd',
  'stream:exit:iterator/pushRead',
  'stream:exit:objects/dataPush',
  'stream:exit:objects/readableEnd',
  'stream:exit:pulls/pushRead',
  'stream:exit:pulls/pushNext',
  'stream:exit:passThrough/pipe',
  'stream:exit:passThrough/push',
  'stream:exit:dataReadable/readableEnd',
  'stream:explicit:passReadable/read',
  'stream:explicit:resumed/resumeEnd',
];

describe('Node stream core, in-process (PR #486)', () => {
  it('behaves before exit as Node with the measured tick order', { timeout: 120_000 }, async () => {
    const sample = beforeExitPrograms().filter(
      ({ id }, i) => (i % 8 === 0 || id.startsWith('shape/')) && id !== 'shape/order',
    );
    const logs = (stdout: string) =>
      Object.fromEntries(
        stdout
          .split('\n')
          .filter((line) => line.startsWith('@@'))
          .map((line) => JSON.parse(line.slice(2)) as [string, string]),
      );
    for (let i = 0; i < sample.length; i += PER_RUN) {
      const batch = sample.slice(i, i + PER_RUN);
      const c = { kind: 'cjs' as const, code: batchCode(batch), cwd: '/app', stdin: [] };
      const [live, here] = await Promise.all([runInNode(c).then(logs), runInRifty(c).then(logs)]);
      for (const { id } of batch) {
        expect(live[id], id).toBeDefined();
        if (id === 'shape/inspected') {
          expect(live[id]).toContain('Symbol(kState)');
          expect(here[id]).toBe(
            'ReadableState { highWaterMark: 65536, buffer: [], bufferIndex: 0, length: 0, pipes: [], awaitDrainWriters: null }',
          );
        } else {
          expect(here[id], id).toBe((ticks as Record<string, string>)[id] ?? live[id]);
        }
      }
    }
  });

  it('behaves at the exit as live Node', { timeout: 180_000 }, async () => {
    const all = new Map(cells().map((c) => [c.id, c]));
    for (let i = 0; i < AT_EXIT.length; i += 5) {
      const batch = AT_EXIT.slice(i, i + 5).map((id) => {
        const cell = all.get(id);
        if (cell === undefined) throw new Error(`no cell ${id}`);
        return cell;
      });
      const out = JSON.parse(
        await runInRifty({
          kind: 'node-cli-eval',
          code: '',
          cwd: '/',
          expectedPhysicalWorkers: batch.length,
          nodeCliEval: {
            sequential: batch.map(({ id, code }) => ({ label: id, nodeArgv: ['-e', code] })),
          },
        }),
      ) as { label: string; stdout: string; code: number }[];
      expect(out.map(({ label, stdout, code }) => ({ label, stdout, exitCode: code }))).toEqual(
        batch.map(({ id, code }) => {
          const node = runNode(code, 'e');
          if (!('stdout' in node)) throw new Error(`${id}: ${JSON.stringify(node)}`);
          expect(node.stdout, `${id} prints`).not.toBe('');
          return { label: id, stdout: node.stdout, exitCode: node.exitCode };
        }),
      );
    }
  });
});
