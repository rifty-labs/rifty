/** kill(2) over the process table (ADR-0634): who a signal reaches and what ends. */
import { execFileSync } from 'node:child_process';
import type { SignalName } from '@riftydev/io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getKernelDispatcher } from '../src/ipc/kernel-dispatcher.ts';
import { SabRing, createSabRing } from '../src/ipc/sab-ring.ts';
import { decodeReply, encodeRequest } from '../src/ipc/sync-rpc.ts';
import {
  type ProcessIO,
  ProcessManager,
  installProcessFederation,
} from '../src/process-manager.ts';
import { FIRST_PID, firstPidAt, pidAfter, signalBit } from '../src/process-signals.ts';
import {
  type WorkerLike,
  clearKernelDispatcher,
  clearKernelWorkerUrl,
  clearWorkerFactoryForTests,
  setKernelWorkerUrl,
  setWorkerFactoryForTests,
} from '../src/spawn-worker.ts';
import type { WorkerInitMessage } from '../src/worker-entry.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 23);

function untilKilled(io: ProcessIO): Promise<void> {
  return new Promise((resolve) =>
    io.signal.addEventListener('abort', () => resolve(), { once: true }),
  );
}

/** A process that catches `signals` and lives on. */
function catching(signals: readonly SignalName[], got: SignalName[]) {
  return (io: ProcessIO): Promise<void> => {
    io.onSignal((signal) => {
      if (!signals.includes(signal)) return false;
      got.push(signal);
      return true;
    });
    return untilKilled(io);
  };
}

class PortWorker implements WorkerLike {
  readonly terminate = vi.fn();
  init: WorkerInitMessage | undefined;
  postMessage(message: unknown): void {
    this.init ??= message as typeof this.init;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

function spawnWorker(manager: ProcessManager) {
  const worker = new PortWorker();
  setWorkerFactoryForTests(() => worker);
  const handle = manager.spawnWorker('node', {
    entry: { kind: 'source', code: 'void 0;', sourceUrl: '/server.js' },
    argv: ['rifty', '/server.js'],
    env: {},
    cwd: '/workspace',
  });
  const port = worker.init?.spec.stdio.ipc;
  if (port === undefined) throw new Error('worker got no control port');
  const controls: unknown[] = [];
  port.onmessage = (event) => controls.push(event.data);
  port.start();
  return { worker, handle, port, controls };
}

describe('ProcessManager.signal', () => {
  beforeEach(() => setKernelWorkerUrl('https://example.invalid/kernel-worker.js'));
  afterEach(() => {
    clearWorkerFactoryForTests();
    clearKernelWorkerUrl();
    clearKernelDispatcher();
  });

  it('checks a pid with signal 0: alive, gone, never there', () => {
    const manager = new ProcessManager();
    const child = manager.spawn('node', untilKilled);
    expect(manager.signal(child.pid, null)).toBe('ok');
    expect(child.signalCode).toBeNull();
    child.kill('SIGKILL');
    expect(manager.signal(child.pid, null)).toBe('ESRCH');
    expect(manager.signal(child.pid, 'SIGTERM')).toBe('ESRCH');
    expect(manager.signal(999_999, null)).toBe('ESRCH');
  });

  it("keeps the host's own processes out of a guest's reach", () => {
    const manager = new ProcessManager();
    const relay = manager.spawn('relay', untilKilled, undefined, { hostOwned: true });
    expect(manager.signal(1, null)).toBe('ok');
    expect(manager.signal(1, 'SIGKILL')).toBe('EPERM');
    expect(manager.signal(relay.pid, 'SIGKILL')).toBe('EPERM');
    expect(relay.signalCode).toBeNull();
    expect(relay.kill('SIGTERM')).toBe(true);
  });

  it('`replace`: the Worker takes the place and pid of the process that started it', async () => {
    const manager = new ProcessManager();
    const ended = vi.fn();
    const parent = manager.spawn('sh', untilKilled);
    const job = manager.spawn('node', untilKilled, parent.pid);
    job.on('exit', ended);
    setWorkerFactoryForTests(() => new PortWorker());
    const spec = {
      entry: { kind: 'source' as const, code: 'void 0;', sourceUrl: '/server.js' },
      argv: ['rifty', '/server.js'],
      env: {},
      cwd: '/workspace',
    };
    const worker = manager.spawnWorker('node server.js', spec, job.pid, { replace: true });
    const child = manager.spawnWorker('node', spec, worker.pid);
    expect(manager.snapshot().slice(1)).toEqual([
      { pid: parent.pid, ppid: 1, command: 'sh' },
      { pid: job.pid, ppid: parent.pid, command: 'node server.js' },
      { pid: child.pid, ppid: job.pid, command: 'node' },
    ]);
    // The process it was is nobody: a late kill of its handle leaves the Worker alone.
    job.kill('SIGKILL');
    expect(ended).not.toHaveBeenCalled();
    const exit = new Promise((resolve) => worker.on('exit', (_code, signal) => resolve(signal)));
    expect(manager.signal(job.pid, 'SIGKILL')).toBe('ok');
    expect(await exit).toBe('SIGKILL');
    expect(manager.signal(job.pid, null)).toBe('ESRCH');
  });

  it('`replace` whose Worker does not start leaves the process it was, as a failed execve', () => {
    const manager = new ProcessManager();
    const job = manager.spawn('node', untilKilled);
    setWorkerFactoryForTests(() => {
      throw new Error('no worker');
    });
    const spec = {
      entry: { kind: 'source' as const, code: 'void 0;', sourceUrl: '/server.js' },
      argv: ['rifty', '/server.js'],
      env: {},
      cwd: '/workspace',
    };
    expect(() => manager.spawnWorker('node', spec, job.pid, { replace: true })).toThrow();
    expect(manager.signal(job.pid, null)).toBe('ok');
    expect(manager.signal(job.pid, 'SIGTERM')).toBe('ok');
    expect(job.signalCode).toBe('SIGTERM');
  });

  it('runs a listener, else the default action; SIGKILL is never caught', async () => {
    const manager = new ProcessManager();
    const got: SignalName[] = [];
    const child = manager.spawn('node', catching(['SIGTERM', 'SIGKILL'], got));
    const descendant = manager.spawn('node', untilKilled, child.pid);
    // The program names its listeners when it runs.
    await Promise.resolve();

    expect(manager.signal(child.pid, 'SIGTERM')).toBe('ok');
    expect(manager.signal(child.pid, 'SIGWINCH')).toBe('ok');
    expect(got).toEqual(['SIGTERM']);
    expect(child.signalCode).toBeNull();
    expect(descendant.signalCode).toBeNull();

    expect(manager.signal(child.pid, 'SIGKILL')).toBe('ok');
    expect(got).toEqual(['SIGTERM']);
    expect(child.signalCode).toBe('SIGKILL');
  });

  describe('a program without a Worker (`childrenOutlive`)', () => {
    /** `sh`: its line stops on its signal, it returns once its child has closed. */
    function shell(manager: ProcessManager) {
      const got: SignalName[] = [];
      const events: string[] = [];
      let release = (): void => {};
      const program = (io: ProcessIO): Promise<void> => {
        io.signal.addEventListener('abort', () => events.push('stopped'), { once: true });
        return new Promise((resolve) => {
          release = () => {
            io.write('stdout', 'last words');
            resolve();
          };
        });
      };
      const sh = manager.spawn('sh', program, undefined, { childrenOutlive: true });
      for (const name of ['stdout', 'exit', 'close'])
        sh.on(name, (...args) => events.push(`${name} ${args.join()}`));
      const child = manager.spawn('node', catching(['SIGTERM'], got), sh.pid);
      return { sh, child, got, events, release: () => release() };
    }

    it('dies alone of a signal; its output closes with its program', async () => {
      const manager = new ProcessManager();
      const { sh, child, got, events, release } = shell(manager);
      await Promise.resolve();
      expect(manager.signal(sh.pid, 'SIGTERM')).toBe('ok');
      expect(events).toEqual(['stopped', 'exit ,SIGTERM']);
      expect(manager.isDying(sh.pid)).toBe(true);
      expect(manager.signal(sh.pid, null)).toBe('ESRCH');
      expect(sh.signal('SIGKILL')).toBe(true);
      expect(() => manager.spawn('node', untilKilled, sh.pid)).toThrow('is terminating');

      expect(manager.signal(child.pid, 'SIGTERM')).toBe('ok');
      expect(got).toEqual(['SIGTERM']);
      expect(child.signalCode).toBeNull();
      release();
      await vi.waitFor(() => expect(events.at(-1)).toBe('close ,SIGTERM'));
      expect(events).toEqual(['stopped', 'exit ,SIGTERM', 'stdout last words', 'close ,SIGTERM']);
      expect(manager.list()).toEqual([]);
    });

    it('takes its orphans with it when the host ends the tree, or its parent ends', async () => {
      for (const how of ['tree', 'parent'] as const) {
        const manager = new ProcessManager();
        const parent = manager.spawn('node', untilKilled);
        const { sh, child, events } = shell(manager);
        const nested = manager.spawn('sh', () => new Promise<void>(() => {}), parent.pid, {
          childrenOutlive: true,
        });
        const orphan = manager.spawn('node', untilKilled, nested.pid);
        await Promise.resolve();
        manager.signal(sh.pid, 'SIGTERM');
        manager.signal(nested.pid, 'SIGTERM');
        expect([child.signalCode, orphan.signalCode]).toEqual([null, null]);
        if (how === 'tree') {
          expect(sh.kill('SIGKILL')).toBe(true);
          expect(child.signalCode).toBe('SIGKILL');
          expect(events.at(-1)).toBe('close ,SIGTERM');
        } else {
          expect(parent.kill()).toBe(true);
          expect(orphan.signalCode).toBe('SIGTERM');
          expect(manager.signal(nested.pid, null)).toBe('ESRCH');
          expect(manager.list().map(({ pid }) => pid)).toEqual([sh.pid, child.pid]);
        }
      }
    });
  });

  it(
    "lets go of an ended program's listener while its parent keeps the handle",
    {
      timeout: 30_000,
    },
    () => {
      const code = `
      import { ProcessManager } from ${JSON.stringify(new URL('../src/process-manager.ts', import.meta.url).href)};
      const manager = new ProcessManager();
      const listen = (io, program) => {
        io.onSignal(() => program.caught);
        return new WeakRef(program);
      };
      const start = (how) => {
        const started = {};
        started.handle = manager.spawn('node', (io) => {
          started.program = listen(io, { caught: false });
          return how === 'exit' ? Promise.resolve() : new Promise(() => {});
        });
        return started;
      };
      const all = ['exit', 'SIGTERM', 'SIGKILL'].map(start);
      const turn = () => new Promise((resolve) => setTimeout(resolve, 10));
      await turn();
      manager.signal(all[1].handle.pid, 'SIGTERM');
      manager.signal(all[2].handle.pid, 'SIGKILL');
      await turn();
      global.gc();
      await turn();
      global.gc();
      console.log(all.map(({ handle, program }) =>
        [handle.exitCode ?? handle.signalCode, program.deref() === undefined].join()).join());
    `;
      const args = ['--expose-gc', '--import', 'tsx', '--input-type=module', '-e', code];
      expect(execFileSync(process.execPath, args, { encoding: 'utf8' }).trim()).toBe(
        '0,true,SIGTERM,true,SIGKILL,true',
      );
    },
  );

  it('hands a Worker only the signals it says it catches', async () => {
    const manager = new ProcessManager();
    installProcessFederation(manager);
    const { worker, handle, controls } = spawnWorker(manager);
    const { syncRing, payloadCapacity } = (worker.init as WorkerInitMessage).spec;
    const ring = SabRing.attach(syncRing, payloadCapacity);
    const publish = async (mask: number): Promise<void> => {
      ring.writeRequest(encodeRequest({ method: 'process.caught-signals', payload: { mask } }));
      expect(decodeReply(await ring.waitReplyAsync(5_000))).toMatchObject({ ok: true });
    };
    await publish(signalBit('SIGINT'));
    expect(manager.signal(handle.pid, 'SIGINT')).toBe('ok');
    await vi.waitFor(() =>
      expect(controls).toContainEqual({ kind: 'control:signal', signal: 'SIGINT' }),
    );
    expect(worker.terminate).not.toHaveBeenCalled();

    // The last listener went: the next one ends it.
    await publish(0);
    expect(manager.signal(handle.pid, 'SIGINT')).toBe('ok');
    expect(handle.signalCode).toBe('SIGINT');
    expect(manager.signal(handle.pid, 'SIGINT')).toBe('ESRCH');
  });

  it('answers a nested realm, and refuses a malformed request', async () => {
    const manager = new ProcessManager();
    installProcessFederation(manager);
    const { handle } = spawnWorker(manager);
    const sibling = manager.spawn('node', untilKilled);
    const { sab, ring } = createSabRing({ payloadCapacity: 2_048 });
    const caller = SabRing.attach(sab, 2_048);
    const dispatcher = getKernelDispatcher();
    dispatcher.attach(ring, { callerPid: handle.pid });
    const call = async (payload: unknown) => {
      caller.writeRequest(encodeRequest({ method: 'process.signal', payload }));
      return decodeReply(await caller.waitReplyAsync(5_000));
    };
    try {
      expect(await call({ pid: sibling.pid, signal: 'SIGNOPE' })).toMatchObject({ ok: false });
      expect(sibling.signalCode).toBeNull();
      expect(await call({ pid: 1, signal: 'SIGTERM' })).toMatchObject({ ok: true, value: 'EPERM' });
      expect(await call({ pid: sibling.pid, signal: 'SIGHUP' })).toMatchObject({
        ok: true,
        value: 'ok',
      });
      expect(sibling.signalCode).toBe('SIGHUP');
      expect(await call({ pid: sibling.pid, signal: null })).toMatchObject({
        ok: true,
        value: 'ESRCH',
      });
    } finally {
      dispatcher.detach(ring);
    }
  });
});

describe('pids of a stored project', () => {
  it('counts on from the clock, so a later session reuses no number of an earlier one', () => {
    const first = new ProcessManager();
    first.startPidsAt(NOW);
    const old = Array.from({ length: 20 }, () => first.spawn('node', untilKilled).pid);
    const second = new ProcessManager();
    // A page reload: seconds later.
    second.startPidsAt(NOW + 3_000);
    const young = Array.from({ length: 20 }, () => second.spawn('node', untilKilled).pid);
    expect(old.filter((pid) => young.includes(pid))).toEqual([]);
    expect(second.signal(old[0] ?? 0, null)).toBe('ESRCH');
  });

  it('stays an int32 above the host pid, before the epoch and past the wrap', () => {
    for (const now of [0, Date.UTC(2025, 0, 1), NOW, NOW + 365 * 7 * DAY, NOW + 365 * 30 * DAY]) {
      const pid = firstPidAt(now);
      expect(pid | 0).toBe(pid);
      expect(pid).toBeGreaterThanOrEqual(FIRST_PID);
    }
    expect(pidAfter(2 ** 31 - 1)).toBe(FIRST_PID);
    expect(pidAfter(FIRST_PID)).toBe(FIRST_PID + 1);
  });
});
