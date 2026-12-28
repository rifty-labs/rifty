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

/**
 * A turn takes 20 ms at least, and as long as it likes on a busy machine: a program ends with its last
 * callback, and a turn more for one too many.
 */
const program = () => {
  let end!: () => void;
  const ended = new Promise<void>((done) => {
    end = () => void realm.timers.setImmediate(() => done());
  });
  return { ended, end };
};

it('a turn that finds a tick waiting runs behind it and behind its microtasks', async () => {
  const out: string[] = [];
  const { ended, end } = program();
  const tick = (run: () => void) => realm.process.riftyProcess.nextTick(run);
  Promise.resolve().then(() =>
    tick(() => {
      out.push('t');
      Promise.resolve().then(() => out.push('tp'));
    }),
  );
  realm.timers.setImmediate(() => {
    out.push('imm');
    end();
  });
  await ended;
  expect(out).toEqual(['t', 'tp', 'imm']);
});

// Node 24.16, a SIGTERM listener that queues a promise job, then a tick: `caught,caught-tick,caught-micro`.
it("a kept signal's listener is a turn of its own: its ticks run before its promise jobs", async () => {
  const out: string[] = [];
  const { ended, end } = program();
  const tick = (run: () => void) => realm.process.riftyProcess.nextTick(run);
  realm.timers.afterDueTimers(() => {
    out.push('caught');
    Promise.resolve().then(() => {
      out.push('job');
      end();
    });
    tick(() => out.push('tick'));
  });
  await ended;
  expect(out).toEqual(['caught', 'tick', 'job']);
});

it('turns that hop keep their order, each closed before the next', async () => {
  const out: string[] = [];
  const { ended, end } = program();
  const tick = (run: () => void) => realm.process.riftyProcess.nextTick(run);
  Promise.resolve().then(() => tick(() => out.push('t')));
  for (const n of [1, 2, 3]) {
    realm.timers.setImmediate(() => {
      out.push(`imm${n}`);
      Promise.resolve().then(() => {
        out.push(`p${n}`);
        tick(() => {
          out.push(`pt${n}`);
          if (n === 3) end();
        });
      });
      tick(() => out.push(`t${n}`));
    });
  }
  await ended;
  expect(out.join()).toBe('t,imm1,t1,p1,pt1,imm2,t2,p2,pt2,imm3,t3,p3,pt3');
});

it('a callback’s error is told before the ticks it queued, and those before its promise jobs', async () => {
  const { runNodeCallback } = await import('./node-callback.ts');
  const out: string[] = [];
  const { ended, end } = program();
  const process = realm.process.riftyProcess;
  const heard = (error: unknown) => void out.push(String(error));
  const { setActiveNodeProcessBootstrap } = await import('./process-bootstrap-identity.ts');
  setActiveNodeProcessBootstrap(process);
  process.on('uncaughtException', heard);
  host.setTimeout(() =>
    runNodeCallback(() => {
      Promise.resolve().then(() => {
        out.push('job');
        end();
      });
      process.nextTick(() => out.push('tick'));
      throw 'uncaught';
    }),
  );
  await ended;
  process.removeListener('uncaughtException', heard);
  setActiveNodeProcessBootstrap(null);
  expect(out).toEqual(['uncaught', 'tick', 'job']);
});

it('a child’s output is in its stream before the end, a tick waiting or not', async () => {
  const { pushInto } = await import('./node-callback.ts');
  const { Readable } = await import('@riftydev/io');
  const stream = new Readable({ read() {} });
  const out: string[] = [];
  const { ended, end } = program();
  const flows = new Promise((done) => stream.once('resume', done));
  stream.on('data', (chunk: unknown) => out.push(String(chunk)));
  stream.on('end', () => {
    out.push('end');
    end();
  });
  stream.on('error', (error: unknown) => out.push(String(error)));
  const push = pushInto(stream);
  await flows;
  await Promise.resolve().then(() => {
    realm.process.riftyProcess.nextTick(() => out.push('t'));
    push('output');
    stream.push(null);
  });
  await ended;
  expect(out).toEqual(['output', 't', 'end']);
});
