/**
 * Fault class: torn-state (docs/process/rules/fault-classes.md). Random programs that make a sync fs call at each
 * frame on the way up from the end of the stack, the replica, code not run yet: the session goes on, and what a
 * call that did not throw wrote is saved or named by `flush()`. A call that threw may lose its own change, and
 * `flush()` does not say so (vfs/opfs-drain-enqueue-out-of-stack-never-settles). Each program in a Worker of its
 * own: `opfs-stack-end-program.fixture.ts`; the seeds are fixed, the heights tried all.
 */
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { expect, it } from 'vitest';
import { type Files, open } from './opfs-stack-end.fixture.ts';

interface Outcome {
  readonly seed: number;
  readonly fenced: string;
  readonly fencedLast: string;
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

  const bad = outcomes.filter(
    ({ flush, later, silentOfReturned }) =>
      flush !== 'answers' || !later || silentOfReturned.length > 0,
  );
  expect(bad).toEqual([]);
  // Of a save without its settle, one at least was in a batch, and ended with it.
  expect(
    outcomes.filter(
      ({ fenced, fencedLast }) => fenced === 'rejects with RangeError' && fencedLast === 'resolves',
    ).length,
    'no program with a call out of stack at its save',
  ).toBeGreaterThan(0);
});

const STAND = '../../../docs/backlog/vfs/reference/opfs-stack-end/disk-programs.mjs';
/**
 * Programs whose own `flush()`, `fence()` or end of a `hold()` ran near the end of the stack: on `c0e637055e` the
 * session stops. KNOWN DIVERGENCE (vfs/opfs-drain-enqueue-out-of-stack-never-settles, "A call that returned"): a
 * change may be off the disk and `flush()` not say so, though its call returned. Annotated, never expected here.
 * `main`: what `c0e637055e` has saved of the program, 2027-01-01, by the same command.
 */
const KNOWN = [
  { seed: 3005, call: 'a chmod that returned', main: [] },
  { seed: 4067, call: 'a rename that returned, its save without its settle', main: [] },
  {
    seed: 4003,
    call: 'a write that returned',
    main: [
      '/d1=dir 493   ',
      '/d11=dir 493   ',
      '/d14=dir 493   ',
      '/p7=file 420  {"atime":1000000,"mtime":1000000} 3',
    ],
  },
];

it.for(KNOWN)(
  '[fault: torn-state] program $seed, $call, then a flush near the end: the session goes on, no less on the disk than on main',
  async ({ seed, main }, { annotate }) => {
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--predictable',
      '--no-warnings',
      '--experimental-transform-types',
      fileURLToPath(new URL(STAND, import.meta.url)),
      String(seed),
      'barriers',
      'empty',
    ]);
    const { window, end } = JSON.parse(stdout) as {
      window: number;
      end: { flush: string; saved: string[]; lost: { p: string; named: boolean }[] };
    };
    expect(window, 'no call out of stack at its save').toBeGreaterThan(0);
    expect(['clean', 'named'], 'flush() answers').toContain(end.flush);
    expect(end.saved.filter((entry) => entry.startsWith('/later='))).toHaveLength(1);
    expect(end.saved).toEqual(expect.arrayContaining(main));
    const unnamed = end.lost.filter(({ named }) => !named).map(({ p }) => p);
    await annotate(
      `not on the disk, not named: ${unnamed.join(' ') || 'none'}`,
      'known-divergence',
    );
  },
);
