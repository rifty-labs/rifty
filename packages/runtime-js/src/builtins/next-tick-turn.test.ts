/** The tick queue over a `postTask` that loses to every other task (`proto/gate-lose.cjs`). */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

type Realm = { process: typeof import('./process.ts'); timers: typeof import('./timers.ts') };
let realm: Realm;
const host = { setTimeout, setImmediate };

beforeAll(async () => {
  vi.resetModules();
  vi.stubGlobal('scheduler', { postTask: (run: () => void) => void host.setTimeout(run, 20) });
  realm = { process: await import('./process.ts'), timers: await import('./timers.ts') };
});
afterAll(() => vi.unstubAllGlobals());

const settle = () => new Promise((done) => host.setTimeout(done, 200));

it('a turn that finds a tick waiting runs behind it and behind its microtasks', async () => {
  const out: string[] = [];
  const tick = (run: () => void) => realm.process.riftyProcess.nextTick(run);
  Promise.resolve().then(() =>
    tick(() => {
      out.push('t');
      Promise.resolve().then(() => out.push('tp'));
    }),
  );
  realm.timers.setImmediate(() => out.push('imm'));
  await settle();
  expect(out).toEqual(['t', 'tp', 'imm']);
});

// Node 24.16, a SIGTERM listener that queues a promise job, then a tick: `caught,caught-tick,caught-micro`.
it("a kept signal's listener is a turn of its own: its ticks run before its promise jobs", async () => {
  const out: string[] = [];
  const tick = (run: () => void) => realm.process.riftyProcess.nextTick(run);
  realm.timers.afterDueTimers(() => {
    out.push('caught');
    Promise.resolve().then(() => out.push('job'));
    tick(() => out.push('tick'));
  });
  await settle();
  expect(out).toEqual(['caught', 'tick', 'job']);
});

it('turns that hop keep their order, each closed before the next', async () => {
  const out: string[] = [];
  const tick = (run: () => void) => realm.process.riftyProcess.nextTick(run);
  Promise.resolve().then(() => tick(() => out.push('t')));
  for (const n of [1, 2, 3]) {
    realm.timers.setImmediate(() => {
      out.push(`imm${n}`);
      Promise.resolve().then(() => {
        out.push(`p${n}`);
        tick(() => out.push(`pt${n}`));
      });
      tick(() => out.push(`t${n}`));
    });
  }
  await settle();
  expect(out.join()).toBe('t,imm1,t1,p1,pt1,imm2,t2,p2,pt2,imm3,t3,p3,pt3');
});
