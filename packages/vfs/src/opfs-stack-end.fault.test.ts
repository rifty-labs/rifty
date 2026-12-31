/**
 * Fault class: torn-state at the end of the stack (E07; docs/process/rules/fault-classes.md). A program
 * that recurses deep enough makes any call it reaches throw `RangeError`, a sync fs call included, and may
 * catch it and go on. Each row runs one call at every distance from the end of the stack, frame by frame
 * and in steps of one stack slot (a spread of 0–16 arguments under it), so every call inside it gets to be
 * the one that throws — a sweep, never one guessed depth. Each function runs once at the bottom first: a
 * lazy compile at the end of the stack fails every time and would hide every call after it.
 *
 * Oracle, wherever the call threw: the drain goes on. No op is left half-queued: every barrier settles, the
 * drain goes idle, the next op is called with no barrier of its own. That the change itself is saved or
 * reported is not judged: backlog `vfs/opfs-stack-end-memory-ahead`. The clock is the OS boundary: the
 * inert one keeps time out of a row, and the same rows run on the realm's.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { COMMIT_ROOM, OpfsDrainScheduler, type PersistOperation } from './opfs-drain-scheduler.ts';
import { SLOTS, atHeight, through } from './opfs-stack-end.fixture.ts';
import { OpfsFsSync } from './opfs-sync.ts';

/** Heights past the last throw a sweep goes on: the window ends where a call never throws. */
const CLEAR = 4;
const MAX_HEIGHT = 5_000;

interface Trial {
  /** What the call threw, if it did. */
  readonly error: unknown;
}

/** The stacks of the throws a sweep met: the call's own, and what a drain reported (`seen`). */
const seen: string[] = [];
const met = (fragment: string) => seen.some((stack) => stack.includes(fragment));

/**
 * Every distance, twice — on code as compiled so far, then after `warm` calls at the bottom (a frame's size, and so where a throw lands, depends on the tier): `call` once
 * at each height and stack slot, from a fresh `make()`, until {@link CLEAR} heights in a row never
 * throw; `judge` after each, at the bottom. No rejection is left unhandled at any of them.
 */
async function sweep<T>(
  make: () => Promise<T> | T,
  call: (subject: T) => void,
  judge: (subject: T, trial: Trial) => Promise<void> | void,
  warm = 400,
): Promise<void> {
  seen.length = 0;
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => void unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    for (const pass of ['cold', 'warm'])
      for (let index = 0; index < (pass === 'cold' ? 1 : warm); index += 1) {
        call(await make());
        if (pass === 'cold' || index === warm - 1) {
          atHeight(-1, () => {});
          for (const slots of SLOTS) through(() => {}, ...slots);
          await sweepOnce(make, call, judge);
        }
      }
    await new Promise((resolve) => hostSetTimeout(resolve, 0));
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  expect(unhandled.map(String)).toEqual([]);
}

async function sweepOnce<T>(
  make: () => Promise<T> | T,
  call: (subject: T) => void,
  judge: (subject: T, trial: Trial) => Promise<void> | void,
): Promise<void> {
  let lastThrow = 0;
  for (let height = 1; height <= lastThrow + CLEAR || lastThrow === 0; height++) {
    if (height > MAX_HEIGHT) throw new Error(`no end of the throws below ${MAX_HEIGHT} frames`);
    for (const slots of SLOTS) {
      const subject = await make();
      const before = seen.length;
      let error: unknown;
      atHeight(height, () =>
        through(
          () => {
            try {
              call(subject);
            } catch (thrown) {
              error = thrown;
            }
          },
          ...slots,
        ),
      );
      if (error !== undefined) seen.push(String((error as Error).stack));
      await judge(subject, { error });
      if (seen.length > before) lastThrow = height; // an async call's throw is its rejection
    }
  }
}

const hostSetTimeout = globalThis.setTimeout;
/** The drain's clock (see the header): it stands, and arms nothing. */
const INERT = {
  now: () => 0,
  setTimeout: () => 0 as unknown as ReturnType<typeof setTimeout>,
  clearTimeout: () => {},
};
/** Settled once the microtasks run out — what an op whose I/O answers in microtasks must do. */
async function inTurn<T>(promise: Promise<T>): Promise<{ value: T } | 'hang'> {
  const turn = new Promise<'hang'>((resolve) => setImmediate(() => resolve('hang')));
  return await Promise.race([promise.then((value) => ({ value })), turn]);
}

let stackTraceLimit: number;
beforeAll(() => {
  stackTraceLimit = Error.stackTraceLimit;
  Error.stackTraceLimit = 50; // the drain's frame within reach of a throw in a deep callee
});
afterAll(() => {
  Error.stackTraceLimit = stackTraceLimit;
});

/** The first line of a trial's throw: where it was. */
const site = ({ error }: Trial) =>
  error instanceof Error ? String(error.stack).split('\n')[1]?.trim() : 'nothing';

/** `call` from an async function with a frame of its own of `count` locals: with 256, wider than the
 * drain's calls before it, so a sweep reaches the call of the task or batch itself (each has its own frame).
 * Its first act a push to `began` (a built-in, no frame of its own): it was called. */
function wide<A>(
  call: (arg: A) => Promise<void>,
  began: A[],
  count: number,
): (arg: A) => Promise<void> {
  const locals = Array.from({ length: count }, (_, index) => `v${index}`);
  const body = `let ${locals.map((v, index) => `${v} = ${index}`).join(', ')}; began.push(arg); await call(arg); return ${locals.join(' + ')};`;
  return new Function('call', 'began', `return async function wide(arg) { ${body} }`)(call, began);
}

interface DrainOptions {
  readonly wide?: number;
  /** The realm's clock, not the inert one. */
  readonly realClock?: boolean;
  /** Ops queued before the call (replica, held): the queue's own stores grow. */
  readonly queued?: number;
}

/** A drain whose op answers at once; `called` the paths each task or batch was called with. */
function drain(
  mode: 'replica' | 'per-file',
  { wide: locals, realClock, queued = 0 }: DrainOptions = {},
) {
  const tasks: PersistOperation[] = [];
  const batches: (readonly PersistOperation[])[] = [];
  const write = async (operation: PersistOperation) => {
    tasks.push(operation);
  };
  const batch = async (operations: readonly PersistOperation[]) => {
    batches.push(operations);
  };
  const scheduler = new OpfsDrainScheduler(
    { onTimeout: () => {} },
    undefined,
    mode === 'replica' ? (locals ? wide(batch, batches, locals) : batch) : undefined,
    realClock ? undefined : INERT,
  );
  const task = locals ? wide(write, tasks, locals) : write;
  const enqueue = (path: string) =>
    mode === 'replica'
      ? scheduler.enqueue('write', [path])
      : scheduler.enqueue('write', [path], task);
  if (queued > 0) scheduler.hold(); // no batch starts by itself: they stay queued
  for (let index = 0; index < queued; index += 1) enqueue(`/q/${index}`);
  const called = () => [...tasks, ...batches.flat()].flatMap(({ paths }) => paths);
  return { scheduler, called, enqueue };
}

/** After the trial: what keeps the drain from going on, if anything does. */
async function halted({ scheduler, called, enqueue }: ReturnType<typeof drain>) {
  let saved = 0;
  const wasCalled = called().length;
  scheduler.observeFlushProgress(({ persisted }) => {
    saved = persisted;
  });
  if ((await inTurn(scheduler.reportingBarrier())) === 'hang')
    return 'reporting barrier never settles';
  const real = await inTurn(
    scheduler.settledBarrier().then(
      () => 'ok',
      () => 'rejected',
    ),
  );
  if (real === 'hang') return 'settled barrier never settles';
  if (real.value !== 'ok') return 'settled barrier rejects';
  if (!scheduler.idle) return 'an op left queued';
  if (saved > 0 && called().length === 0 && wasCalled === 0)
    return 'counted as saved, its task never called';
  enqueue('/d/later');
  if ((await inTurn(scheduler.settledBarrier())) === 'hang' || !called().includes('/d/later'))
    return 'the next op is never called';
  return null;
}

const ENQUEUE = 'OpfsDrainScheduler.enqueue';
const ACTIVATE = 'OpfsDrainScheduler.activate';
/** Each row's sites a sweep must meet (a frame in a throw's stack): else it checked nothing there. */
const SCHEDULER_ROWS: [string, 'replica' | 'per-file', DrainOptions, string[]][] = [
  ['replica', 'replica', {}, [ENQUEUE]],
  ['per-file', 'per-file', {}, [ENQUEUE, ACTIVATE]],
  ['replica, on the realm clock,', 'replica', { realClock: true }, [ENQUEUE]],
  ['per-file, on the realm clock,', 'per-file', { realClock: true }, [ENQUEUE, ACTIVATE]],
  ['replica, 16 ops queued,', 'replica', { queued: 16 }, [ENQUEUE]],
  ['replica, 17 ops queued,', 'replica', { queued: 17 }, [ENQUEUE]],
  ['per-file, a wide task', 'per-file', { wide: 256 }, [ACTIVATE]],
];

for (const [label, mode, options, reach] of SCHEDULER_ROWS)
  it(
    `${label} drain: an enqueue at every distance from the end of the stack queues the op whole or not at all`,
    {
      timeout: 120_000,
    },
    async () => {
      const wrong: string[] = [];
      let refused = 0;
      await sweep(
        () => drain(mode, options),
        ({ enqueue }) => enqueue('/d/x'),
        async (subject, trial) => {
          const why = await halted(subject);
          if (why) wrong.push(`${why}; threw ${site(trial)}`);
          if (trial.error === undefined && !subject.called().includes('/d/x')) refused += 1;
        },
      );
      for (const place of reach) expect(met(place), place).toBe(true);
      if (options.wide)
        expect(refused).toBeGreaterThan(0); // the call of the task itself threw
      else expect(refused).toBe(0);
      expect([...new Set(wrong)]).toEqual([]);
    },
  );

// The stack the queue's own stores need is observed, not specified: they get by with a quarter of the room.
it('per-file drain with a quarter of the stack room, in a process that never ran it: no enqueue leaves an op half-queued', () => {
  const run = execFileSync(
    process.execPath,
    [
      '--experimental-transform-types',
      '--disable-warning=ExperimentalWarning',
      fileURLToPath(new URL('./opfs-stack-end.fixture.ts', import.meta.url)),
      String(COMMIT_ROOM.length / 4),
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 },
  );
  const { thrown, stuck } = JSON.parse(run);
  expect(thrown).toBeGreaterThan(0);
  expect(stuck).toEqual([]);
}, 90_000);

const BARRIERS: Record<string, (scheduler: OpfsDrainScheduler) => void> = {
  reportingBarrier: (scheduler) => void scheduler.reportingBarrier(),
  settledBarrier: (scheduler) => void scheduler.settledBarrier(),
};

const BATCHES: [string, DrainOptions][] = [
  ['', {}],
  [', a wide batch', { wide: 256 }],
  [', on the realm clock', { realClock: true }],
  [', a wide batch on the realm clock', { wide: 256, realClock: true }],
];

for (const [name, barrier] of Object.entries(BARRIERS))
  for (const [label, options] of BATCHES)
    it(
      `replica drain${label}: ${name} at every distance from the end of the stack leaves the queued ops whole`,
      {
        timeout: 120_000,
      },
      async () => {
        const wrong: string[] = [];
        await sweep(
          () => {
            const subject = drain('replica', options);
            subject.scheduler.hold(); // no batch starts by itself: the barrier admits it
            subject.enqueue('/d/x');
            return subject;
          },
          ({ scheduler }) => barrier(scheduler),
          async (subject, trial) => {
            const why = await halted(subject);
            if (why) wrong.push(`${why}; threw ${site(trial)}`);
          },
        );
        expect(met('OpfsDrainScheduler.admitBatch')).toBe(true);
        expect([...new Set(wrong)]).toEqual([]);
      },
    );

it('replica drain: a sync request at every distance from the end of the stack leaves a live gather timer', async () => {
  const wrong: string[] = [];
  await sweep(
    async () => {
      // The realm's clock moves between two reads of it, by more at one arming than at the next.
      let time = 0;
      let step = 0;
      const armed = new Set<() => void>();
      const batches: PersistOperation[] = [];
      const scheduler = new OpfsDrainScheduler(
        { onTimeout: () => {} },
        undefined,
        async (operations) => {
          batches.push(...operations);
        },
        {
          now: () => {
            time += step;
            return time;
          },
          setTimeout: (run) => {
            armed.add(run);
            return run as unknown as ReturnType<typeof setTimeout>;
          },
          clearTimeout: (id) => void armed.delete(id as unknown as () => void),
        },
      );
      scheduler.enqueue('write', ['/first']);
      await scheduler.settledBarrier();
      step = 1;
      scheduler.enqueue('write', ['/gathers']);
      step = 0;
      const fire = () => {
        time += 1_000;
        for (const run of [...armed]) {
          armed.delete(run);
          run();
        }
      };
      return { scheduler, batches, fire };
    },
    ({ scheduler }) => scheduler.requestSync(),
    async ({ batches, fire }, trial) => {
      fire(); // no barrier: the timer alone
      if (!batches.some(({ paths }) => paths[0] === '/gathers'))
        wrong.push(`the gathered op waits for a barrier; threw ${site(trial)}`);
    },
  );
  expect(met('OpfsDrainScheduler.armGather')).toBe(true);
  expect([...new Set(wrong)]).toEqual([]);
});

it(
  'OpfsFsSync, per-file: a writeFileSync at every distance from the end of the stack: flush settles and the next write of its directory goes with no barrier',
  {
    timeout: 120_000,
  },
  async () => {
    vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
    const wrong: string[] = [];
    const directory = {
      getDirectoryHandle: async () => directory,
    } as unknown as FileSystemDirectoryHandle;
    const mounted: OpfsFsSync[] = [];
    const bytes = new Uint8Array([7]);
    try {
      await sweep(
        async () => {
          const disk = new Set<string>();
          const fs = new OpfsFsSync(
            directory,
            {
              readFile: () => Promise.reject(new Error('not read here')),
              writeFile: async (path) => void disk.add(path),
              rm: async () => {},
            },
            { timers: INERT },
          );
          mounted.push(fs);
          fs.mkdirSync('/d');
          await fs.flush();
          return { fs, disk };
        },
        ({ fs }) => fs.writeFileSync('/d/x', bytes),
        async ({ fs, disk }, trial) => {
          fs.writeFileSync('/d/later', bytes);
          await new Promise((resolve) => setImmediate(resolve));
          if (!disk.has('/d/later'))
            wrong.push(`the next write waits for a barrier; threw ${site(trial)}`);
          if ((await inTurn(fs.flush())) === 'hang')
            wrong.push(`flush never settles; threw ${site(trial)}`);
        },
      );
    } finally {
      for (const fs of mounted) fs.closeAll();
      vi.restoreAllMocks();
    }
    expect(met(ACTIVATE)).toBe(true);
    expect([...new Set(wrong)]).toEqual([]);
  },
);
