/**
 * Fault class: torn-state (docs/process/rules/fault-classes.md). Random programs that make a sync fs call at each
 * frame on the way up from the end of the stack, the replica, code not run yet: the session goes on, and what a
 * call that did not throw wrote is saved or named by `flush()`. A call that threw may lose its own change, and
 * `flush()` does not say so (vfs/opfs-drain-enqueue-out-of-stack-never-settles). Each program in a Worker of its
 * own: `opfs-stack-end-program.fixture.ts`; the seeds are fixed, the heights tried all.
 */
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { expect, it } from 'vitest';
import { type Files, open } from './opfs-stack-end.fixture.ts';

interface Outcome {
  readonly seed: number;
  readonly fenced: string;
  readonly flush: string;
  readonly later: boolean;
  readonly silentOfReturned: readonly string[];
}
const SEEDS = Array.from({ length: 5 }, (_, n) => n + 1);

async function run(seed: number, files: Files): Promise<Outcome> {
  const worker = new Worker(new URL('./opfs-stack-end-program.fixture.ts', import.meta.url), {
    workerData: { seed, files },
    resourceLimits: { stackSizeMb: 1 },
    execArgv: ['--experimental-transform-types', '--disable-warning=ExperimentalWarning'],
  });
  const [outcome] = (await once(worker, 'message')) as [Outcome];
  await worker.terminate();
  return outcome;
}

it('[fault: torn-state] programs near the end of the stack: the session goes on, what did not throw is saved or named', async () => {
  const files: Files = new Map();
  const before = await open({ files });
  for (const path of ['/p0', '/p1', '/p2', '/p3']) before.writeFileSync(path, new Uint8Array([0]));
  await before.flush();
  before.closeAll();

  const outcomes: Outcome[] = [];
  const left = [...SEEDS];
  const next = async () => {
    for (let seed = left.shift(); seed !== undefined; seed = left.shift())
      outcomes.push(await run(seed, files));
  };
  await Promise.all([next(), next()]);

  expect(
    outcomes.filter(({ fenced }) => fenced === 'rejects with RangeError').length,
    'no program with a call out of stack at its save',
  ).toBeGreaterThan(0);
  const bad = outcomes.filter(
    ({ flush, later, silentOfReturned }) =>
      flush !== 'answers' || !later || silentOfReturned.length > 0,
  );
  expect(bad).toEqual([]);
});
