/** kill(2) over the process table (ADR-0634): who a signal reaches and what ends. */
import { execFileSync } from 'node:child_process';
import { type SignalName, realmRecord } from '@riftydev/io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getKernelDispatcher } from '../src/ipc/kernel-dispatcher.ts';
import { SabRing, createSabRing } from '../src/ipc/sab-ring.ts';
import type { SyncRpcCallerContext } from '../src/ipc/sync-handlers.ts';
import { decodeReply, encodeRequest } from '../src/ipc/sync-rpc.ts';
import { decodeIpcFrame } from '../src/process-control-frame.ts';
import {
  type ProcessIO,
  ProcessManager,
  installProcessFederation,
} from '../src/process-manager.ts';
import { FIRST_PID, firstPidAt, pidAfter, signalBit } from '../src/process-signals.ts';
import {
  KERNEL_GUEST_DEATH_KEY,
  KERNEL_PROCESS_SPEC_KEY,
  KERNEL_SYNC_BINARY_CALL_KEY,
  KERNEL_SYNC_CALL_KEY,
  type KernelProcessSpec,
  assertGuestAlive,
  atGuestDeath,
  isGuestDead,
  publishKernelProcessSpec,
  publishKernelSyncApi,
} from '../src/shared-globals.ts';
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
  readonly #heard = new Map<string, (event: MessageEvent) => void>();
  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    this.#heard.set(type, listener);
  }
  removeEventListener(type: string): void {
    this.#heard.delete(type);
  }
  /** What the browser reports when its program throws and nothing catches it. */
  throws(message: string): void {
    this.#heard.get('error')?.({ message } as unknown as MessageEvent);
  }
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
  const { syncRing, payloadCapacity } = (worker.init as WorkerInitMessage).spec;
  const caller = SabRing.attach(syncRing, payloadCapacity);
  installProcessFederation(manager);
  const call = async (method: string, payload: unknown) => {
    caller.writeRequest(encodeRequest({ method, payload }));
    return decodeReply(await caller.waitReplyAsync(5_000));
  };
  const publish = async (mask: number): Promise<void> => {
    expect(await call('process.caught-signals', { mask })).toMatchObject({ ok: true });
  };
  return { worker, handle, port, controls, call, publish };
}

/** npm in a Worker; `sh` and the server are commands npm's realm runs itself. */
async function npmTree() {
  const manager = new ProcessManager();
  const { handle: npm, controls, call, publish } = spawnWorker(manager);
  const start = async (command: string, ppid: number): Promise<number> => {
    const reply = await call('process.reserve', { command, ppid, cwd: '/' });
    const pid = Number(reply.value);
    expect(await call('process.commit', { pid })).toMatchObject({ ok: true });
    return pid;
  };
  const sh = await start('sh', npm.pid);
  const server = await start('node', sh);
  return { manager, npm, controls, publish, call, sh, server };
}

describe('ProcessManager.signal', () => {
  beforeEach(() => setKernelWorkerUrl('https://example.invalid/kernel-worker.js'));
  afterEach(() => {
    for (const key of [KERNEL_GUEST_DEATH_KEY, KERNEL_PROCESS_SPEC_KEY])
      Reflect.deleteProperty(realmRecord, key);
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
      expect(manager.signals.isDying(sh.pid)).toBe(true);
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

    it("after `exec` its signals are the program's, and it ends with it", async () => {
      const manager = new ProcessManager();
      const { sh, child, got, events } = shell(manager);
      await Promise.resolve();
      manager.replaced(sh.pid, child.pid);
      expect(sh.signal('SIGTERM')).toBe(true);
      expect([got, events]).toEqual([['SIGTERM'], []]);
      expect(manager.signal(sh.pid, null)).toBe('ok');
      expect(manager.signal(sh.pid, 'SIGKILL')).toBe('ok');
      expect([child.signalCode, sh.signalCode]).toEqual(['SIGKILL', null]);
    });

    it("the terminal's signal after `exec` is the program's, whose status it ends with", async () => {
      const manager = new ProcessManager();
      const heard: SignalName[] = [];
      const parent = manager.spawn('node', catching(['SIGINT'], heard));
      let exit = (): void => {};
      const line = (io: ProcessIO): Promise<void> =>
        new Promise((resolve) => {
          exit = () => {
            io.complete(4);
            resolve();
          };
        });
      const sh = manager.spawn('sh', line, parent.pid, { childrenOutlive: true });
      const got: SignalName[] = [];
      const program = manager.spawn('node', catching(['SIGINT'], got), sh.pid);
      await Promise.resolve();
      manager.replaced(sh.pid, program.pid);

      expect(parent.signalTree('SIGINT')).toBe(true);
      expect([heard, got]).toEqual([['SIGINT'], ['SIGINT']]);
      expect(manager.signals.isDying(sh.pid)).toBe(false);
      expect([sh.signalCode, program.signalCode]).toEqual([null, null]);
      program.kill('SIGKILL');
      exit();
      await vi.waitFor(() => expect(sh.exitCode ?? sh.signalCode).not.toBeNull());
      expect([sh.exitCode, sh.signalCode]).toEqual([4, null]);
    });

    it('a `timeout` stays beside its program: a signal to the group it does not catch is its end', async () => {
      const manager = new ProcessManager();
      const dies = async (signal: SignalName): Promise<boolean> => {
        const parent = manager.spawn('node', catching([signal], []));
        const timeout = manager.spawn('timeout', untilKilled, parent.pid, {
          childrenOutlive: true,
        });
        const program = manager.spawn('node', catching([signal], []), timeout.pid);
        await Promise.resolve();
        manager.replaced(timeout.pid, program.pid, true);
        parent.signalTree(signal);
        return manager.signals.isDying(timeout.pid);
      };
      expect(await dies('SIGUSR2')).toBe(true);
      expect(await dies('SIGTERM')).toBe(false);
    });

    it('dies alone with the program that `exec` put in its place', async () => {
      const manager = new ProcessManager();
      const { sh, child, events } = shell(manager);
      const outer = manager.spawn('sh', () => new Promise<void>(() => {}), undefined, {
        childrenOutlive: true,
      });
      const inner = manager.spawn('sh', () => new Promise<void>(() => {}), outer.pid, {
        childrenOutlive: true,
      });
      const program = manager.spawn('node', untilKilled, inner.pid);
      await Promise.resolve();
      manager.replaced(outer.pid, inner.pid);
      expect(outer.signal('SIGTERM')).toBe(true);
      expect([outer.signalCode, inner.signalCode]).toEqual(['SIGTERM', 'SIGTERM']);
      expect([program.signalCode, sh.signalCode, child.signalCode, events]).toEqual([
        null,
        null,
        null,
        [],
      ]);
      expect(outer.kill('SIGKILL')).toBe(true);
      expect(program.signalCode).toBe('SIGKILL');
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

  it('the terminal signal: a parent with no listener outlives the child that caught it', async () => {
    const manager = new ProcessManager();
    const got: SignalName[] = [];
    const npm = manager.spawn('npm', untilKilled);
    let finish!: () => void;
    const server = manager.spawn(
      'node',
      (io) => {
        io.onSignal((signal) => got.push(signal) > 0);
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      },
      npm.pid,
    );
    const plain = manager.spawn('node', untilKilled, npm.pid);
    const outside = manager.spawn('node', untilKilled);
    await Promise.resolve();

    expect(npm.signalTree('SIGINT')).toBe(true);
    expect(plain.signalCode).toBe('SIGINT');
    expect([npm.signalCode, server.signalCode]).toEqual([null, null]);
    // A second Ctrl-C reaches the listener again.
    expect(npm.signalTree('SIGINT')).toBe(true);
    expect(got).toEqual(['SIGINT', 'SIGINT']);
    // npm passes the signal on to its `sh`, which is dying of it already.
    expect(npm.signal('SIGINT')).toBe(true);
    expect([npm.signalCode, server.signalCode]).toEqual([null, null]);

    finish();
    await vi.waitFor(() => expect(npm.signalCode).toBe('SIGINT'));
    expect([server.exitCode, server.signalCode]).toEqual([0, null]);
    expect(outside.signalCode).toBeNull();
    expect(npm.signalTree('SIGINT')).toBe(false);
  });

  it('SIGQUIT ends at once a tree that catches only SIGINT', async () => {
    const manager = new ProcessManager();
    const got: SignalName[] = [];
    const parent = manager.spawn('sh', untilKilled);
    const child = manager.spawn('node', catching(['SIGINT'], got), parent.pid);
    await Promise.resolve();
    parent.signalTree('SIGINT');
    expect(parent.signalCode).toBeNull();
    parent.signalTree('SIGQUIT');
    // Node: dead of the first already, whatever ends what is below it.
    expect([parent.signalCode, child.signalCode]).toEqual(['SIGINT', 'SIGQUIT']);
  });

  it('a signal for a process dead of another one is taken, and reaches nobody', async () => {
    const manager = new ProcessManager();
    const got: SignalName[] = [];
    const sh = manager.spawn('sh', untilKilled);
    const server = manager.spawn('node', catching(['SIGINT'], got), sh.pid);
    await Promise.resolve();
    expect(sh.signalTree('SIGINT')).toBe(true);
    // A supervisor's own `child.kill()` after the key.
    expect(manager.signal(sh.pid, 'SIGTERM')).toBe('ok');
    expect([sh.signalCode, server.signalCode, got]).toEqual([null, null, ['SIGINT']]);
    // The hard end is no signal: it takes the tree down.
    sh.kill('SIGKILL');
    expect([sh.signalCode, server.signalCode]).toEqual(['SIGINT', 'SIGKILL']);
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
    const { worker, handle, controls, publish } = spawnWorker(manager);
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

  it('the terminal signal in a nested realm: asks its ledger, tells who is dying first', async () => {
    const { manager, npm, controls, call, sh, server } = await npmTree();
    const mask = signalBit('SIGINT');
    expect(await call('process.caught-signals', { pid: server, mask: -1 })).toMatchObject({
      ok: false,
    });
    expect(await call('process.caught-signals', { pid: server, mask })).toMatchObject({
      ok: true,
    });
    // It ended while its word was on the way.
    expect(await call('process.caught-signals', { pid: 999_999, mask })).toMatchObject({
      ok: true,
    });

    expect(npm.signalTree('SIGINT')).toBe(true);
    const told = [
      { kind: 'control:signal', signal: 'SIGINT', pid: npm.pid, dying: true },
      { kind: 'control:signal', signal: 'SIGINT', pid: sh, dying: true },
      { kind: 'control:signal', signal: 'SIGINT', pid: server },
    ];
    await vi.waitFor(() => expect(controls).toEqual(told));
    // npm passes the signal on to sh.
    expect(await call('process.signal', { pid: sh, signal: 'SIGINT', tree: false })).toMatchObject({
      value: 'ok',
    });
    expect([npm.signalCode, manager.signal(sh, null)]).toEqual([null, 'ok']);

    await call('process.settle', { pid: server, code: 0, signal: null });
    // The last that caught it is gone: the dead above it leave the table together.
    await vi.waitFor(() =>
      expect(controls).toEqual([...told, { kind: 'control:kill-tree', signal: 'SIGINT', pid: sh }]),
    );
    await call('process.settle', { pid: sh, code: null, signal: 'SIGINT' });
    await vi.waitFor(() => expect(npm.signalCode).toBe('SIGINT'));
  });

  it('the terminal signal in a nested realm after `exec`: its ledger is told, the program alone hears', async () => {
    const { npm, controls, call, sh, server } = await npmTree();
    await call('process.caught-signals', { pid: server, mask: signalBit('SIGINT') });
    expect(await call('process.replaced', { pid: sh })).toMatchObject({ ok: false });
    expect(
      await call('process.replaced', { pid: sh, program: server, stays: false }),
    ).toMatchObject({
      ok: true,
    });
    // Its end was faster than the word of it.
    expect(
      await call('process.replaced', { pid: 999_999, program: server, stays: false }),
    ).toMatchObject({
      ok: true,
    });
    expect(npm.signalTree('SIGINT')).toBe(true);
    await vi.waitFor(() =>
      expect(controls).toEqual([
        { kind: 'control:signal', signal: 'SIGINT', pid: npm.pid, dying: true },
        { kind: 'control:signal', signal: 'SIGINT', pid: server },
      ]),
    );
  });

  // The word of `exec` lost is the tree before B43: «asks its ledger, tells who is dying first».
  it('the word of `exec` twice is one; from a realm that does not run that sh, none', async () => {
    const { manager, npm, controls, call, sh, server } = await npmTree();
    const other = spawnWorker(manager);
    await call('process.caught-signals', { pid: server, mask: signalBit('SIGINT') });
    expect(
      await other.call('process.replaced', { pid: sh, program: server, stays: false }),
    ).toMatchObject({
      ok: true,
    });
    expect(npm.signalTree('SIGTERM')).toBe(true);
    await vi.waitFor(() =>
      expect(controls).toContainEqual({
        kind: 'control:signal',
        signal: 'SIGTERM',
        pid: sh,
        dying: true,
      }),
    );

    const again = await npmTree();
    await again.call('process.caught-signals', { pid: again.server, mask: signalBit('SIGINT') });
    for (let i = 0; i < 2; i++)
      expect(
        await again.call('process.replaced', {
          pid: again.sh,
          program: again.server,
          stays: false,
        }),
      ).toMatchObject({ ok: true });
    expect(again.npm.signalTree('SIGINT')).toBe(true);
    await vi.waitFor(() =>
      expect(again.controls).toEqual([
        { kind: 'control:signal', signal: 'SIGINT', pid: again.npm.pid, dying: true },
        { kind: 'control:signal', signal: 'SIGINT', pid: again.server },
      ]),
    );
  });

  it('the word of `exec` from a `sh` file`s Worker of itself: its program alone hears, and it ends as that did', async () => {
    const { manager, npm: sh, sh: between, controls, call, publish, server } = await npmTree();
    await publish(0);
    await call('process.caught-signals', { pid: server, mask: signalBit('SIGINT') });
    expect(
      await call('process.replaced', { pid: sh.pid, program: server, stays: false }),
    ).toMatchObject({ ok: true });
    expect(manager.signal(sh.pid, 'SIGINT')).toBe('ok');
    const heard = { kind: 'control:signal', signal: 'SIGINT', pid: server };
    await vi.waitFor(() => expect(controls).toEqual([heard]));
    for (const pid of [server, between])
      await call('process.settle', { pid, code: null, signal: 'SIGINT' });
    expect(sh.signalCode).toBeNull();
    // `runShFile`: dead of what its program died of.
    await call('process.signal', { pid: sh.pid, signal: 'SIGINT', tree: false });
    await vi.waitFor(() => expect(sh.signalCode).toBe('SIGINT'));
  });

  it('a realm tells the ledger above of an `exec` in a process it runs and in its own', () => {
    const calls: unknown[] = [];
    publishKernelSyncApi({
      call: (method: string, payload: unknown) => {
        calls.push([method, payload]);
        return method === 'process.reserve' ? 50 : null;
      },
      callBinary: () => {},
    } as never);
    publishKernelProcessSpec({ pid: 41 } as KernelProcessSpec);
    try {
      const manager = new ProcessManager();
      const sh = manager.spawn('sh', untilKilled, 41, { federated: true });
      calls.length = 0;
      manager.replaced(sh.pid, 51);
      manager.replaced(sh.pid, 51, true);
      manager.replaced(41, 50);
      manager.replaced(41, 50, true);
      manager.replaced(42, 51);
      expect(calls).toEqual([
        ['process.replaced', { pid: 50, program: 51, stays: false }],
        ['process.replaced', { pid: 50, program: 51, stays: true }],
        ['process.replaced', { pid: 41, program: 50, stays: false }],
      ]);
    } finally {
      for (const key of [KERNEL_SYNC_CALL_KEY, KERNEL_SYNC_BINARY_CALL_KEY])
        Reflect.deleteProperty(realmRecord, key);
    }
  });

  it('the word of `exec` after the signal: sh died of it, as a sh before its `exec`', async () => {
    const { manager, npm, controls, call, publish, sh, server } = await npmTree();
    await publish(signalBit('SIGINT'));
    expect(npm.signalTree('SIGINT')).toBe(true);
    const heard = { kind: 'control:signal', signal: 'SIGINT' };
    await vi.waitFor(() =>
      expect(controls).toContainEqual({ kind: 'control:kill-tree', signal: 'SIGINT', pid: sh }),
    );
    expect(controls.slice(0, 3)).toEqual([
      { kind: 'control:signal', signal: 'SIGINT', pid: sh, dying: true },
      { kind: 'control:signal', signal: 'SIGINT', pid: server, dying: true },
      heard,
    ]);
    const before = controls.length;
    expect(
      await call('process.replaced', { pid: sh, program: server, stays: false }),
    ).toMatchObject({
      ok: true,
    });
    // npm's own next one comes after anything the word gave sh.
    expect(manager.signal(npm.pid, 'SIGINT')).toBe('ok');
    await vi.waitFor(() => expect(controls).toHaveLength(before + 1));
    expect([manager.signals.isDying(sh), controls.at(-1)]).toEqual([true, heard]);
  });

  it('the word of `exec` after its program or its sh ended: no signal for either', async () => {
    const { manager, npm, controls, call, publish, sh, server } = await npmTree();
    await publish(signalBit('SIGINT'));
    await call('process.settle', { pid: server, code: 4, signal: null });
    expect(
      await call('process.replaced', { pid: sh, program: server, stays: false }),
    ).toMatchObject({
      ok: true,
    });
    // sh ends with its program's status; the key finds it between the two.
    expect(npm.signalTree('SIGINT')).toBe(true);
    expect(manager.signal(npm.pid, 'SIGINT')).toBe('ok');
    const heard = { kind: 'control:signal', signal: 'SIGINT' };
    await vi.waitFor(() => expect(controls).toHaveLength(2));
    expect(controls).toEqual([heard, heard]);
    await call('process.settle', { pid: sh, code: 4, signal: null });
    expect(
      await call('process.replaced', { pid: sh, program: server, stays: false }),
    ).toMatchObject({
      ok: true,
    });
  });

  it('a parent dead of the signal stops its program, and waits for no child started since', async () => {
    const manager = new ProcessManager();
    const got: SignalName[] = [];
    let finish!: () => void;
    let stopped = false;
    const sh = manager.spawn('sh', async (io) => {
      await new Promise((resolve) => io.signal.addEventListener('abort', resolve));
      stopped = true;
      io.complete(0);
    });
    const server = manager.spawn(
      'node',
      (io) => {
        io.onSignal((signal) => got.push(signal) > 0);
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      },
      sh.pid,
    );
    await Promise.resolve();
    expect(sh.signalTree('SIGINT')).toBe(true);
    await vi.waitFor(() => expect(stopped).toBe(true));
    // Its program is over; the child still handles the signal.
    expect([sh.exitCode, sh.signalCode, server.exitCode, server.signalCode]).toEqual(
      Array(4).fill(null),
    );
    const late = manager.spawn('late', untilKilled, sh.pid);
    finish();
    await vi.waitFor(() => expect(sh.signalCode).toBe('SIGINT'));
    expect([server.exitCode, late.signalCode]).toEqual([0, 'SIGINT']);
  });

  it('a parent dead in a synchronous call ends once it has passed on what its child wrote last', async () => {
    const manager = new ProcessManager();
    const { worker, handle: parent, call } = spawnWorker(manager);
    let passedOn!: () => void;
    getKernelDispatcher().register('blocks', (_, caller) => {
      passedOn = manager.signals.relayedBy(caller as SyncRpcCallerContext);
      return null;
    });
    // Two parents wait for the same end of a child; only one of them has output to pass on.
    const other = manager.spawn('sh', untilKilled);
    const finish: (() => void)[] = [];
    for (const { pid } of [parent, other])
      manager.spawn(
        'node',
        (io) => {
          io.onSignal(() => true);
          return new Promise<void>((resolve) => finish.push(resolve));
        },
        pid,
      );
    await call('blocks', null);
    for (const tree of [parent, other]) expect(tree.signalTree('SIGINT')).toBe(true);
    for (const end of finish) end();
    await vi.waitFor(() => expect(other.signalCode).toBe('SIGINT'));
    expect(worker.terminate).not.toHaveBeenCalled();
    passedOn();
    await vi.waitFor(() => expect(parent.signalCode).toBe('SIGINT'));
    expect(worker.terminate).toHaveBeenCalled();
  });

  it("this realm's own process, told it is dead, is dead for whoever asks", async () => {
    const manager = new ProcessManager();
    const seen: string[] = [];
    atGuestDeath(() => seen.push('told'));
    atGuestDeath(() => seen.push('gone'))();
    expect(isGuestDead()).toBe(false);
    expect(assertGuestAlive).not.toThrow();
    publishKernelProcessSpec({ pid: 777 } as KernelProcessSpec);
    manager.signalHosted(778, 'SIGINT', true);
    expect(isGuestDead()).toBe(false);
    manager.signalHosted(777, 'SIGINT', true);
    expect([isGuestDead(), seen]).toEqual([true, ['told']]);
    // The built worker's `process` comes from another copy of the kernel than its process table.
    vi.resetModules();
    expect((await import('../src/shared-globals.ts')).isGuestDead()).toBe(true);
    // Its call unwinds as an exit already told: no report, no second status.
    expect(assertGuestAlive).toThrow(
      expect.objectContaining({ code: 'RIFTY_PROCESS_EXIT', exitCode: 0 }),
    );
  });

  it('a parent in a nested realm learns it is dying before its child ends of the same signal', async () => {
    const { npm, controls, publish, call, sh, server } = await npmTree();
    await publish(signalBit('SIGTERM'));
    await call('process.caught-signals', { pid: sh, mask: 0 });
    await call('process.caught-signals', { pid: server, mask: 0 });

    expect(npm.signalTree('SIGTERM')).toBe(true);
    // Else sh answers its child's end, 143, where Node says SIGTERM.
    await vi.waitFor(() =>
      expect(controls[0]).toEqual({
        kind: 'control:signal',
        signal: 'SIGTERM',
        pid: sh,
        dying: true,
      }),
    );
  });

  it('a parent hears the key before its child ends of it, and cannot change what the child died of', async () => {
    const { manager, npm, controls, publish, call, sh, server } = await npmTree();
    await publish(signalBit('SIGINT'));
    for (const pid of [sh, server]) await call('process.caught-signals', { pid, mask: 0 });
    expect(npm.signalTree('SIGINT')).toBe(true);
    // Else a supervisor takes the end for a crash and starts another.
    await vi.waitFor(() => expect(controls).toHaveLength(5));
    const told = { kind: 'control:signal', signal: 'SIGINT' };
    const end = { kind: 'control:kill-tree', signal: 'SIGINT' };
    expect(controls).toEqual([
      { ...told, pid: sh, dying: true },
      { ...told, pid: server, dying: true },
      told,
      { ...end, pid: server },
      { ...end, pid: sh },
    ]);
    // Its listener kills the child by SIGTERM.
    expect(manager.signal(server, 'SIGTERM')).toBe('ok');
    expect(controls).toHaveLength(5);
  });

  it('a command of this realm with no children stops at its end, not at the word that it is dying', async () => {
    const manager = new ProcessManager();
    // `sh -c 'sleep 9'`: it completes as soon as it is stopped.
    const sleep = manager.spawn('sh', untilKilled);
    await Promise.resolve();
    manager.signalHosted(sleep.pid, 'SIGINT', true);
    // The key's own frame for the parent comes next; the end must not overtake it.
    await new Promise((resolve) => setTimeout(resolve));
    expect([sleep.exitCode, sleep.signalCode]).toEqual([null, null]);
    expect(manager.kill(sleep.pid, 'SIGINT')).toBe(true);
    expect(sleep.signalCode).toBe('SIGINT');
  });

  it('a realm told that a process it hosts is dying tells the process, and signals it no more', async () => {
    const manager = new ProcessManager();
    const { handle, controls } = spawnWorker(manager);
    manager.signalHosted(handle.pid, 'SIGINT', true);
    expect(manager.signal(handle.pid, 'SIGINT')).toBe('ok');
    expect(handle.signalCode).toBeNull();
    await vi.waitFor(() =>
      expect(controls).toEqual([
        { kind: 'control:signal', signal: 'SIGINT', pid: handle.pid, dying: true },
      ]),
    );
    expect(manager.signal(handle.pid, 'SIGTERM')).toBe('ok');
    expect(handle.signalCode).toBeNull();
    handle.kill('SIGTERM');
    await vi.waitFor(() => expect(handle.signalCode).toBe('SIGINT'));
  });

  it('a dying process that ends by itself first still died of the signal', async () => {
    const manager = new ProcessManager();
    const { handle, port } = spawnWorker(manager);
    manager.signalHosted(handle.pid, 'SIGINT', true);
    port.postMessage({ kind: 'control:self-exit', code: 0 });
    await vi.waitFor(() => expect([handle.exitCode, handle.signalCode]).toEqual([null, 'SIGINT']));

    // sh of `npm run`: it runs in npm's realm and goes on with its line when its child ends.
    let finish!: () => void;
    const sh = manager.spawn(
      'sh',
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await Promise.resolve();
    manager.signalHosted(sh.pid, 'SIGINT', true);
    finish();
    await vi.waitFor(() => expect([sh.exitCode, sh.signalCode]).toEqual([null, 'SIGINT']));
  });

  it('a dying process that throws before it hears of it still died of the signal', async () => {
    const manager = new ProcessManager();
    const { handle, worker } = spawnWorker(manager);
    manager.signalHosted(handle.pid, 'SIGINT', true);
    worker.throws('Uncaught Error: late');
    await vi.waitFor(() => expect([handle.exitCode, handle.signalCode]).toEqual([null, 'SIGINT']));
  });

  it('refuses a malformed dying frame', () => {
    const frame = { kind: 'control:signal', signal: 'SIGINT', pid: 7, dying: true };
    expect(decodeIpcFrame(frame)).toEqual(frame);
    expect(() => decodeIpcFrame({ ...frame, dying: false })).toThrow(TypeError);
    expect(() => decodeIpcFrame({ kind: 'control:signal', signal: 'SIGINT', dying: true })).toThrow(
      TypeError,
    );
  });

  it('answers a nested realm, and refuses a malformed request', async () => {
    const manager = new ProcessManager();
    installProcessFederation(manager);
    const { handle } = spawnWorker(manager);
    const sibling = manager.spawn('node', untilKilled);
    const alone = manager.spawn('node', untilKilled);
    const got: SignalName[] = [];
    const child = manager.spawn('node', catching(['SIGTERM'], got), sibling.pid);
    await Promise.resolve();
    const { sab, ring } = createSabRing({ payloadCapacity: 2_048 });
    const caller = SabRing.attach(sab, 2_048);
    const dispatcher = getKernelDispatcher();
    dispatcher.attach(ring, { callerPid: handle.pid });
    const call = async (payload: unknown) => {
      caller.writeRequest(encodeRequest({ method: 'process.signal', payload }));
      return decodeReply(await caller.waitReplyAsync(5_000));
    };
    try {
      expect(await call({ pid: sibling.pid, signal: 'SIGNOPE', tree: false })).toMatchObject({
        ok: false,
      });
      expect(sibling.signalCode).toBeNull();
      expect(await call({ pid: child.pid, signal: 'SIGTERM' })).toMatchObject({ ok: false });
      expect(got).toEqual([]);
      // `timeout` in that realm: the child hears it, and its parent waits for it.
      expect(await call({ pid: sibling.pid, signal: 'SIGTERM', tree: true })).toMatchObject({
        ok: true,
        value: 'ok',
      });
      expect([got, sibling.signalCode]).toEqual([['SIGTERM'], null]);
      expect(await call({ pid: 1, signal: 'SIGTERM', tree: false })).toMatchObject({
        ok: true,
        value: 'EPERM',
      });
      expect(await call({ pid: alone.pid, signal: 'SIGHUP', tree: false })).toMatchObject({
        ok: true,
        value: 'ok',
      });
      expect(alone.signalCode).toBe('SIGHUP');
      expect(await call({ pid: alone.pid, signal: null, tree: false })).toMatchObject({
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
