import { BroadcastChannel } from 'node:worker_threads';
import { describe, expect, it, vi } from 'vitest';
import { globalProcessManager } from '../../../packages/kernel/src/index.ts';
import { inFlightIo } from '../../../packages/runtime-js/src/builtins/fs-io-submitted.ts';
import { CaseDeadline, PhysicalWorkerClock, type PhysicalWorkerProgress } from './case-bounds.ts';
import { runInRifty } from './run-in-rifty.ts';
import type { ParityCase } from './types.ts';

// A hang guard no row reaches (traps.md wall-clock-assertion-under-load). Real-child rows
// take the runner's default 30 s deadline; measured at load ~58: ~15 s per child, start-up
// included. Deadline arithmetic is `CaseDeadline`'s rows.
const HANG_GUARD_MS = 180_000;
// The six 5 s children of the green row plus a Worker start each (~15 s under load).
const SLOW_CHILDREN_GUARD_MS = 300_000;

function spawnCase(
  files: Readonly<Record<string, string>>,
  expectedPhysicalWorkers: number,
  code: string,
): ParityCase {
  return {
    kind: 'child-worker',
    expectedPhysicalWorkers,
    cwd: '/project',
    setup: {
      files: Object.fromEntries(Object.entries(files).map(([n, s]) => [`project/${n}`, s])),
    },
    code: `
      const { spawn } = require('node:child_process');
      const cwd = require('node:process').cwd();
      const run = (file) => new Promise((resolve) => {
        const child = spawn('node', [file], { cwd });
        let out = '';
        child.stdout.on('data', (chunk) => { out += chunk; });
        child.once('close', (code) => resolve(out + ':' + code));
      });
      ${code}
    `,
  };
}

// Six children of 5 s each: the case's run is ≥ 30 s plus start-ups, past the 10 s drain cap
// and the 30 s deadline it started with.
const SLOW_CHILDREN = 6;
const SLOW_CASE = spawnCase(
  { 'slow.js': "setTimeout(() => process.stdout.write('slept'), 5000);" },
  SLOW_CHILDREN,
  `(async () => { for (let i = 0; i < ${SLOW_CHILDREN}; i++) console.log(await run('slow.js')); })();`,
);

describe('PhysicalWorkerClock', () => {
  function clockAt(expected: number) {
    const time = { now: 100 };
    const beats: PhysicalWorkerProgress[] = [];
    const clock = new PhysicalWorkerClock(
      expected,
      (p) => beats.push(p),
      () => time.now,
    );
    return { time, beats, clock };
  }

  it('stands still while any constructed child is alive, overlapping ones included', () => {
    const { time, clock } = clockAt(2);
    expect(clock.parentClock()).toBe(100);
    time.now = 105;
    clock.constructed();
    time.now = 900;
    clock.constructed();
    expect(clock.parentClock()).toBe(105);
    time.now = 1_500;
    clock.exited();
    expect(clock.parentClock()).toBe(105);
    time.now = 4_000;
    clock.exited();
    time.now = 4_030;
    expect(clock.parentClock()).toBe(135);
  });

  it('counts a child constructed after every earlier one exited (a late fork)', () => {
    const { time, clock } = clockAt(2);
    clock.constructed();
    time.now = 600;
    clock.exited();
    time.now = 900;
    expect(clock.parentClock()).toBe(400);
    clock.constructed();
    time.now = 20_000;
    expect(clock.parentClock()).toBe(400);
  });

  it('beats on the declared constructions and exits only, never past them', () => {
    const { beats, clock } = clockAt(1);
    clock.constructed();
    clock.exited();
    clock.constructed();
    clock.exited();
    clock.constructed();
    expect(beats).toEqual([
      { constructed: 1, exited: 0, expected: 1 },
      { constructed: 1, exited: 1, expected: 1 },
    ]);
    expect(clock.progress()).toEqual({ constructed: 3, exited: 2, expected: 1 });
  });

  it('refuses an exit without a construction', () => {
    expect(() => clockAt(1).clock.exited()).toThrow(
      'physical Worker exited without a construction',
    );
  });
});

describe('CaseDeadline', () => {
  it('expires only after its length without a declared child event, naming the last one', () => {
    vi.useFakeTimers();
    try {
      const expired: string[] = [];
      const deadline = new CaseDeadline(
        1_000,
        (e) => expired.push(e.message),
        setTimeout,
        clearTimeout,
      );
      for (let exited = 0; exited < 5; exited++) {
        vi.advanceTimersByTime(999);
        deadline.progress({ constructed: exited + 1, exited, expected: 5 });
      }
      vi.advanceTimersByTime(999);
      expect(expired).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(expired).toEqual([
        'rifty parity case timed out after 1000ms; last declared physical Worker progress: constructed 5, exited 4, expected 5',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('expires without any event, and not once cleared', () => {
    vi.useFakeTimers();
    try {
      const expired: string[] = [];
      new CaseDeadline(1_000, (e) => expired.push(e.message), setTimeout, clearTimeout);
      new CaseDeadline(500, (e) => expired.push(e.message), setTimeout, clearTimeout).clear();
      vi.advanceTimersByTime(5_000);
      expect(expired).toEqual(['rifty parity case timed out after 1000ms']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('physical-worker case: children are the work, the drain is the parent', () => {
  it(
    'stays green when its children together outlast the drain cap and the case deadline',
    async () => {
      await expect(runInRifty(SLOW_CASE)).resolves.toBe('slept:0\n'.repeat(SLOW_CHILDREN));
    },
    SLOW_CHILDREN_GUARD_MS,
  );

  it(
    'still awaits a child forked from a timer after the first child exited',
    async () => {
      const stdout = await runInRifty(
        spawnCase(
          { 'quick.js': "process.stdout.write('q');" },
          2,
          `
          run('quick.js').then((first) => {
            console.log(first);
            setTimeout(() => run('quick.js').then((second) => console.log('late', second)), 300);
          });
        `,
        ),
      );
      expect(stdout).toBe('q:0\nlate q:0\n');
    },
    HANG_GUARD_MS,
  );

  it(
    'fails loudly when the guest constructs one more child than the case declares',
    async () => {
      await expect(
        runInRifty(
          spawnCase(
            { 'quick.js': "process.stdout.write('q');" },
            1,
            "(async () => { console.log(await run('quick.js')); console.log(await run('quick.js')); })();",
          ),
        ),
      ).rejects.toThrow(/expected 1 typed-bootstrap Workers.*constructed 2, initialized 2/);
    },
    HANG_GUARD_MS,
  );

  it('refuses createMessageChannel (in-realm, no deadline) before running the case', async () => {
    // Read before anything is installed.
    const setup = vi.fn(() => undefined);
    const c: ParityCase = {
      ...spawnCase({ 'hang.js': 'setInterval(() => {}, 1000);' }, 1, "run('hang.js');"),
      get setup() {
        return setup();
      },
    };
    await expect(
      runInRifty(c, { createMessageChannel: () => new MessageChannel() }),
    ).rejects.toThrow('createMessageChannel is refused on a physical Worker case');
    expect(setup).not.toHaveBeenCalled();
  });

  // Stall-injected REDs: each bound still catches its hang.
  it(
    'reds at the drain cap on a handle the parent leaks after its last child exited',
    async () => {
      await expect(
        runInRifty(
          spawnCase(
            { 'quick.js': "process.stdout.write('q');" },
            1,
            "run('quick.js').then((out) => { console.log(out); setInterval(() => {}, 1000); });",
          ),
        ),
      ).rejects.toThrow(/keepalive drain cap \(10000ms\).*\(1 active ref\(s\)\)/);
    },
    HANG_GUARD_MS,
  );

  it.concurrent(
    'reds at the case deadline on a child that never exits',
    async () => {
      await expect(
        runInRifty(
          spawnCase(
            { 'hang.js': 'setInterval(() => {}, 1000);' },
            1,
            "run('hang.js').then(console.log);",
          ),
        ),
      ).rejects.toThrow(
        'rifty parity case timed out after 30000ms; last declared physical Worker progress: constructed 1, exited 0, expected 1',
      );
    },
    HANG_GUARD_MS,
  );

  it.concurrent(
    'reds at the case deadline on a guest that forks without end: only declared children are progress',
    async () => {
      const name = `rifty-case-bounds-forks-${Date.now()}-${Math.random()}`;
      const probe = new BroadcastChannel(name);
      let ended = 0;
      probe.onmessage = () => {
        ended += 1;
      };
      try {
        await expect(
          runInRifty(
            spawnCase(
              { 'quick.js': "process.stdout.write('q');" },
              1,
              `const probe = new BroadcastChannel(${JSON.stringify(name)});
               const loop = () => run('quick.js').then(() => { probe.postMessage('ended'); loop(); });
               loop();`,
            ),
          ),
        ).rejects.toThrow(
          /^rifty parity case timed out after 30000ms; last declared physical Worker progress: constructed \d+, exited 1, expected 1$/,
        );
        // The undeclared second child ended too: forks went on, not one hung child.
        expect(ended).toBeGreaterThanOrEqual(2);
      } finally {
        probe.close();
      }
    },
    HANG_GUARD_MS,
  );
});

describe('in-realm case', () => {
  /** Long enough for a program left behind to go on. */
  const NEXT: ParityCase = { code: "setTimeout(() => console.log('next'), 50);" };
  /** A step every 150 ms: the machine is slow, the program goes on. */
  const steps = (count: number, step: string) => `
    const fs = require('node:fs');
    fs.mkdirSync('a');
    const slow = () => { const t = performance.now(); while (performance.now() - t < 150); };
    (async () => {
      for (let i = 0; i < ${count}; i++) { slow(); ${step} }
      console.log('files', fs.readdirSync('a').length);
    })();
  `;

  it.each([
    ['callback', "await new Promise((done) => fs.writeFile('a/' + i, 'x', done));"],
    ['promise', "await fs.promises.writeFile('a/' + i, 'x');"],
    ['timer', "fs.writeFileSync('a/' + i, 'x'); await new Promise((done) => setTimeout(done, 1));"],
  ])(
    'stays green past the drain cap while its awaits follow each other: %s',
    async (_kind, step) => {
      await expect(runInRifty({ cwd: '/home/project', code: steps(10, step) })).resolves.toBe(
        'files 10\n',
      );
    },
    HANG_GUARD_MS,
  );

  it.each([
    ['a leaked interval', 'setInterval(() => {}, 1000);'],
    ['a leaked interval that fires all the time', 'setInterval(() => {}, 20);'],
    [
      'a leaked handle beside awaits that follow each other',
      `setTimeout(() => {}, 5000);
       (async () => { for (;;) await require('node:fs').promises.stat('/'); })();`,
    ],
  ])(
    'reds at the 1 s drain cap on %s',
    async (_name, code) => {
      await expect(runInRifty({ code })).rejects.toThrow(
        /keepalive drain cap \(1000ms\).*\([12] active ref\(s\)\)/,
      );
    },
    HANG_GUARD_MS,
  );

  it.each([
    ['fs requests', "await fs.promises.stat('a')"],
    ['timers', 'await new Promise((done) => setTimeout(done, 1))'],
    ['immediates', 'await new Promise((done) => setImmediate(done))'],
    [
      "node:crypto's pool",
      "await new Promise((done) => require('node:crypto').pbkdf2('a', 'b', 1, 8, 'sha256', done))",
    ],
  ])(
    'reds at the bound of its whole run on %s without end, and nothing of it runs after',
    async (_name, step) => {
      const g = globalThis as { __riftyCaseBoundsTurns?: number };
      g.__riftyCaseBoundsTurns = 0;
      try {
        await expect(
          runInRifty(
            {
              cwd: '/home/project',
              code: `const fs = require('node:fs');
                fs.mkdirSync('a');
                (async () => { for (;;) { ${step}; globalThis.__riftyCaseBoundsTurns++; } })();`,
            },
            { caseTimeoutMs: 1_500 },
          ),
        ).rejects.toThrow('rifty parity case timed out after 1500ms');
        const turns = g.__riftyCaseBoundsTurns;
        expect(turns).toBeGreaterThan(0);
        await expect(runInRifty(NEXT)).resolves.toBe('next\n');
        expect(g.__riftyCaseBoundsTurns).toBe(turns);
      } finally {
        Reflect.deleteProperty(g, '__riftyCaseBoundsTurns');
      }
    },
    HANG_GUARD_MS,
  );

  it(
    'after the drain cap a request it had not begun is dropped, not left for the next process end',
    async () => {
      await expect(
        runInRifty({
          code: `const fs = require('node:fs');
            setInterval(() => { fs.writeFile('/left', 'x', () => {}); }, 1);
            setInterval(() => {}, 1000);`,
        }),
      ).rejects.toThrow(/keepalive drain cap/);
      expect(inFlightIo().size).toBe(0);
    },
    HANG_GUARD_MS,
  );

  it(
    'does not count what the program computes before its loop starts',
    async () => {
      const code = `const t = performance.now(); while (performance.now() - t < 300);
        setTimeout(() => console.log('done'), 1);`;
      await expect(runInRifty({ code }, { caseTimeoutMs: 100 })).resolves.toBe('done\n');
    },
    HANG_GUARD_MS,
  );

  it(
    'after the drain cap nothing of the case runs in the next one',
    async () => {
      const g = globalThis as { __riftyCaseBoundsTurns?: number };
      g.__riftyCaseBoundsTurns = 0;
      try {
        await expect(
          runInRifty({
            code: `setInterval(() => { globalThis.__riftyCaseBoundsTurns++; }, 5);
              (async () => {
                for (;;) {
                  await require('node:fs').promises.stat('/');
                  globalThis.__riftyCaseBoundsTurns++;
                }
              })();`,
          }),
        ).rejects.toThrow(/keepalive drain cap/);
        const turns = g.__riftyCaseBoundsTurns;
        expect(turns).toBeGreaterThan(0);
        await expect(runInRifty(NEXT)).resolves.toBe('next\n');
        expect(g.__riftyCaseBoundsTurns).toBe(turns);
      } finally {
        Reflect.deleteProperty(g, '__riftyCaseBoundsTurns');
      }
    },
    HANG_GUARD_MS,
  );

  it.each([
    [
      'prints on an interval past the cap, whenever it fires',
      `let n = 0;
       const t = setInterval(() => {
         globalThis.__riftyCaseBoundsChild.turns++;
         console.log('child line');
         if (++n === 40) clearInterval(t);
       }, 50);`,
    ],
    [
      'prints once after the cap and exits',
      `setTimeout(() => {
         globalThis.__riftyCaseBoundsChild.turns++;
         console.log('child line');
       }, 1250);`,
    ],
  ])(
    'after the drain cap its same-realm child neither runs, prints nor exits in the next one: %s',
    async (_name, childCode) => {
      // The child's own global writes stay its own; a shared object's do not.
      const g = globalThis as { __riftyCaseBoundsChild?: { turns: number } };
      const child = { turns: 0 };
      g.__riftyCaseBoundsChild = child;
      try {
        await expect(
          runInRifty({
            cwd: '/project',
            setup: {
              files: {
                'project/child.cjs': `globalThis.__riftyCaseBoundsChild.turns++;\n${childCode}`,
              },
            },
            code: `const { spawn } = require('node:child_process');
              const child = spawn('node', ['/project/child.cjs'], { stdio: ['ignore', 'pipe', 'pipe'] });
              child.stdout.on('data', () => console.log('from old child'));
              child.on('exit', (code, signal) => console.log('from old exit', code, signal));`,
          }),
        ).rejects.toThrow(/keepalive drain cap \(1000ms\)/);
        const { turns } = child;
        expect(turns).toBeGreaterThan(0);
        await expect(
          runInRifty({ code: "setTimeout(() => console.log('next fully ran'), 700);" }),
        ).resolves.toBe('next fully ran\n');
        expect(child.turns).toBe(turns);
      } finally {
        Reflect.deleteProperty(g, '__riftyCaseBoundsChild');
      }
    },
    HANG_GUARD_MS,
  );

  it(
    "a green case's let-go child ends with it: its stdout stays, nothing of the child runs in the next one",
    async () => {
      const g = globalThis as { __riftyCaseBoundsChild?: { turns: number } };
      const child = { turns: 0 };
      g.__riftyCaseBoundsChild = child;
      try {
        await expect(
          runInRifty({
            cwd: '/project',
            setup: {
              files: {
                'project/child.cjs': `globalThis.__riftyCaseBoundsChild.turns++;
                  setInterval(() => globalThis.__riftyCaseBoundsChild.turns++, 50);`,
              },
            },
            code: `const c = require('node:child_process').spawn('node', ['/project/child.cjs'], {
                detached: true,
                stdio: 'ignore',
              });
              c.unref();
              setTimeout(() => console.log('parent done'), 200);`,
          }),
        ).resolves.toBe('parent done\n');
        const { turns } = child;
        expect(turns).toBeGreaterThan(0);
        await expect(
          runInRifty({ code: "setTimeout(() => console.log('next fully ran'), 700);" }),
        ).resolves.toBe('next fully ran\n');
        expect(child.turns).toBe(turns);
      } finally {
        Reflect.deleteProperty(g, '__riftyCaseBoundsChild');
      }
    },
    HANG_GUARD_MS,
  );

  it.each([
    ['a fork no one listens to', "cp.fork('/project/child.cjs');", 'capped'],
    ['a fork', "heard(cp.fork('/project/child.cjs'));", 'capped'],
    [
      'a fork a green case let go',
      `const c = heard(cp.fork('/project/child.cjs'));
       c.unref();
       c.channel.unref();`,
      'green',
    ],
    ['a spawn', "heard(cp.spawn('node', ['/project/child.cjs']));", 'capped'],
    [
      'an execFile',
      "cp.execFile('node', ['/project/child.cjs'], () => globalThis.__riftyCaseBoundsHeard.push('callback'));",
      'capped',
    ],
  ])(
    'the end of a child its case left alive reaches no listener and ends no drain of the next one: %s',
    async (_name, start, end) => {
      const g = globalThis as { __riftyCaseBoundsHeard?: string[] };
      const heard: string[] = [];
      g.__riftyCaseBoundsHeard = heard;
      try {
        const first = runInRifty({
          cwd: '/project',
          setup: {
            files: {
              'project/child.cjs': "process.on('message', () => {}); setInterval(() => {}, 50);",
            },
          },
          drainCapMs: 200,
          code: `const cp = require('node:child_process');
            const heard = (child) => {
              for (const event of ['disconnect', 'exit', 'close'])
                child.on(event, () => globalThis.__riftyCaseBoundsHeard.push(event));
              return child;
            };
            ${start}
            setTimeout(() => console.log('parent done'), 50);`,
        });
        if (end === 'green') await expect(first).resolves.toBe('parent done\n');
        else await expect(first).rejects.toThrow(/keepalive drain cap \(200ms\)/);
        await expect(
          runInRifty({ code: "setTimeout(() => console.log('next fully ran'), 100);" }),
        ).resolves.toBe('next fully ran\n');
        expect(heard).toEqual([]);
      } finally {
        Reflect.deleteProperty(g, '__riftyCaseBoundsHeard');
      }
    },
    HANG_GUARD_MS,
  );

  it(
    'after the drain cap a process that lived before the case lives on',
    async () => {
      let ended!: () => void;
      const outer = globalProcessManager.spawn('outer', (io) => {
        ended = () => io.complete(0);
        return new Promise<void>(() => {});
      });
      try {
        await expect(runInRifty({ code: 'setInterval(() => {}, 1000);' })).rejects.toThrow(
          /keepalive drain cap \(1000ms\)/,
        );
        expect([outer.exitCode, outer.signalCode]).toEqual([null, null]);
      } finally {
        ended();
      }
      expect(outer.exitCode).toBe(0);
    },
    HANG_GUARD_MS,
  );
});
