import { spawnSync } from 'node:child_process';
import { execPath } from 'node:process';
import { NotImplementedError, realmRecord } from '@riftydev/io';
import { type IpcFrame, KERNEL_PROCESS_SPEC_KEY, type KernelProcessSpec } from '@riftydev/kernel';
import { isGuestDead } from '@riftydev/kernel/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  awaitDrain,
  exitNodeProcessAfterJobs,
  resetKeepalive,
  takeUnhandledRejection,
} from '../internal/event-loop-keepalive.ts';
import { installNodeStartupOptions } from '../internal/node-startup-options.ts';
import {
  handleRealmUncaughtError,
  handleRealmUnhandledRejection,
  installUnhandledErrorTrap,
} from '../internal/realm-error-traps.ts';
import { installNodeProcessShim } from '../ipc/install-process.ts';
import { coverage } from '../module-loader/coverage-edits.ts';
import { setActiveNodeProcessBootstrap } from './process-bootstrap-identity.ts';
import {
  beginNodeProcessNaturalExit,
  dispatchUncaughtException,
  dispatchUnhandledRejection,
  forgetNodeProcessFatal,
  isNodeProcessExiting,
  terminateFatal,
  terminateNodeProcess,
} from './process-lifecycle-events.ts';
import { setDefaultProcessOutputSink } from './process-stdio-writer.ts';
import { NodeProcess, resetNodeProcessExit, riftyProcess } from './process.ts';
import {
  afterDueTimers,
  clearTimeout as riftyClearTimeout,
  setTimeout as riftySetTimeout,
} from './timers.ts';

// ADR-0445 fault rows (observable-order): `exit()` re-entered from an `'exit'`
// listener, or called again by a timer that listener scheduled (vitest's
// onExit `setTimeout(() => process.exit(), 1)`), never re-emits `'exit'` and
// never sends the kernel a second, different exit request.

// Node has none: the browser's, as the realm trap asks a program's own listeners with it.
class ErrorEventShim extends Event {
  readonly error: unknown;
  constructor(type: string, init: ErrorEventInit) {
    super(type, init);
    this.error = init.error;
  }
}
vi.stubGlobal('ErrorEvent', ErrorEventShim);

const originalProcess = (globalThis as { process?: unknown }).process;

// The loop's clock, read from the OS: a row moves it past a timer's ms (AGENTS §Fidelity, OS readings).
const clock = vi.hoisted(() => {
  const read = performance.now.bind(performance);
  const clock = { ahead: 0 };
  performance.now = () => read() + clock.ahead;
  return clock;
});

afterEach(() => {
  resetKeepalive();
  Object.defineProperty(globalThis, 'process', {
    value: originalProcess,
    writable: true,
    configurable: true,
  });
});

function processWithControl(
  awaitTermination?: () => never,
  sealOutput?: () => void,
): {
  readonly process: ReturnType<typeof installNodeProcessShim>;
  readonly frames: unknown[];
  /** To the process, as its parent does. */
  send(frame: IpcFrame): void;
  flush(): Promise<void>;
  readonly stderr: string[];
} {
  const ipc = new MessageChannel();
  const frames: unknown[] = [];
  const stderr: string[] = [];
  let flushed: (() => void) | undefined;
  ipc.port2.onmessage = (event) => {
    if (event.data === 'flush') flushed?.();
    else frames.push(event.data);
  };
  const flush = () =>
    new Promise<void>((resolve) => {
      flushed = resolve;
      ipc.port1.postMessage('flush');
    });
  ipc.port2.start();
  const spec: KernelProcessSpec = {
    pid: 2,
    ppid: 1,
    argv: ['node', '/entry.js'],
    env: {},
    cwd: '/workspace',
    stdio: {
      stdout: { write: () => {} },
      stderr: {
        write: (bytes: Uint8Array) => {
          stderr.push(new TextDecoder().decode(bytes));
        },
      },
      stdin: new MessageChannel().port1,
      ipc: ipc.port1,
    },
    ...(awaitTermination === undefined ? {} : { awaitTermination }),
    ...(sealOutput === undefined ? {} : { sealOutput }),
  };
  const send = (frame: IpcFrame): void => ipc.port2.postMessage(frame);
  return { process: installNodeProcessShim(spec), frames, send, stderr, flush };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));
const exitSignal = (exitCode: number) =>
  expect.objectContaining({ code: 'RIFTY_PROCESS_EXIT', exitCode });

describe('process.exit re-entry (ADR-0445)', () => {
  // The synchronous listener can still end the process. A job queued there cannot
  // take the terminal between dispatch and the entry host's report.
  for (const route of ['exit', 'reallyExit', 'nested', 'tick', 'exitCode'] as const) {
    it(`a begun fatal keeps its report across ${route}`, async () => {
      const error = new Error('first');
      let seals = 0;
      const { process, frames, stderr, flush } = processWithControl(undefined, () => {
        seals++;
      });
      let job: Promise<void> | undefined;
      process.once('exit', () => {
        if (route === 'nested') return process.exit(0);
        if (route === 'tick') return process.nextTick(() => process.exit(0));
        job = Promise.resolve().then(() => {
          if (route === 'exitCode') {
            process.exitCode = 0;
            return;
          }
          const end = () =>
            route === 'exit'
              ? process.exit(0)
              : Reflect.apply(Reflect.get(process, 'reallyExit'), process, [0]);
          expect(end).toThrow(exitSignal(0));
        });
      });
      expect(dispatchUncaughtException(error, 'uncaughtException').kind).toBe(
        route === 'nested' ? 'exited' : 'unhandled',
      );
      await job;
      const status = route === 'nested' ? 0 : 1;
      const terminal = terminateFatal(error);
      await flush();
      expect(terminal).toMatchObject({ exitCode: status });
      expect(seals).toBe(Number(route === 'nested'));
      expect(frames).toEqual([{ kind: 'control:self-exit', code: status }]);
      if (route === 'nested') expect(stderr).toEqual([]);
      else expect(stderr.join('').split('Error: first')).toHaveLength(2);
    });
  }

  for (const mode of ['nested-exit', 'nested-reallyExit', 'queued-exit', 'ordinary'] as const) {
    it(`realm error trap with ${mode} in fatal exit listener`, async () => {
      let seals = 0;
      const { process, frames, stderr, flush } = processWithControl(undefined, () => {
        seals++;
      });
      const realm = new EventTarget();
      installUnhandledErrorTrap(
        realm as unknown as Parameters<typeof installUnhandledErrorTrap>[0],
      );
      let queued: Promise<void> | undefined;
      process.once('exit', () => {
        if (mode === 'nested-exit') process.exit(0);
        if (mode === 'nested-reallyExit')
          Reflect.apply(Reflect.get(process, 'reallyExit'), process, [0]);
        if (mode === 'queued-exit') {
          queued = Promise.resolve().then(() => {
            expect(() => process.exit(0)).toThrow(exitSignal(0));
          });
        }
      });
      const event = Object.assign(new Event('error', { cancelable: true }), {
        error: new Error('timer'),
      });
      realm.dispatchEvent(event);
      await queued;
      await flush();
      const nested = mode === 'nested-exit' || mode === 'nested-reallyExit';
      // The process prints its report itself, not the browser.
      expect(event.defaultPrevented).toBe(true);
      expect(stderr.join('').split('Error: timer\n')).toHaveLength(nested ? 1 : 2);
      expect(seals).toBe(Number(nested));
      expect(frames).toEqual([{ kind: 'control:self-exit', code: nested ? 0 : 1 }]);
    });
  }

  it('a canceled realm report leaves a queued real exit free to seal', async () => {
    let seals = 0;
    const { process, frames, flush } = processWithControl(undefined, () => {
      seals++;
    });
    const realm = new EventTarget();
    installUnhandledErrorTrap(realm as unknown as Parameters<typeof installUnhandledErrorTrap>[0]);
    realm.addEventListener('error', (e) => e.preventDefault());
    const end = Promise.resolve().then(() => process.exit(3));
    realm.dispatchEvent(
      Object.assign(new Event('error', { cancelable: true }), { error: new Error('canceled') }),
    );
    await expect(end).rejects.toMatchObject({ exitCode: 3 });
    await flush();
    expect(seals).toBe(1);
    expect(frames).toEqual([{ kind: 'control:self-exit', code: 3 }]);
  });

  for (const ended of [true, false]) {
    it(`a tick replacing global process uses the installed process, ended=${ended}`, async () => {
      const { process } = processWithControl(undefined, () => {});
      const seen: string[] = [];
      const fallback = () => seen.push('singleton');
      riftyProcess.on('uncaughtException', fallback);
      process.on('uncaughtException', () => seen.push('installed'));
      try {
        process.nextTick(() => {
          Reflect.set(globalThis, 'process', {});
          throw new Error('late');
        });
        if (ended) expect(() => process.exit(3)).toThrow(exitSignal(3));
        await Promise.resolve();
      } finally {
        Reflect.set(globalThis, 'process', process);
        riftyProcess.off('uncaughtException', fallback);
      }
      expect(seen).toEqual(ended ? [] : ['installed']);
    });
  }

  it.each(['throw', 'rejection'])(
    'a queued %s cannot report through a sealed explicit exit',
    (route) => {
      let seals = 0;
      const { process } = processWithControl(undefined, () => {
        seals++;
      });
      const seen: unknown[] = [];
      process.on('uncaughtExceptionMonitor', (error: unknown) => seen.push(error));
      expect(() => process.exit(3)).toThrow(exitSignal(3));
      expect(() => process.exit(4)).toThrow(exitSignal(4));
      const late = new Error('late');
      const canceled =
        route === 'throw'
          ? handleRealmUncaughtError(late)
          : handleRealmUnhandledRejection(late, Promise.resolve());
      expect(canceled).toBe(true);
      expect(seen).toEqual([]);
      expect(seals).toBe(1);
      expect(process.exitCode).toBe(4);
    },
  );

  it("requests a natural exit after the jobs its 'exit' listeners queued, with their exitCode", async () => {
    const { process, frames, flush } = processWithControl();
    const seen: string[] = [];
    process.on('exit', async (code) => {
      seen.push(`exit ${code}`);
      for (let i = 0; i < 100; i++) await null;
      await flush();
      seen.push(`requests ${frames.length}`);
      process.exitCode = 4;
    });
    process.on('exit', () => {
      riftySetTimeout(() => seen.push('timer'), 0);
    });
    await expect(exitNodeProcessAfterJobs(process)).rejects.toEqual(exitSignal(4));
    await flush();
    expect(seen).toEqual(['exit 0', 'requests 0']);
    expect(frames).toEqual([{ kind: 'control:self-exit', code: 4 }]);
  });

  it("no frame from the parent reaches a listener once 'exit' began", async () => {
    const { process, frames, send } = processWithControl();
    const seen: string[] = [];
    let running: () => void = () => {};
    const parentSends = (): void => {
      send({ kind: 'ipc:message', payload: 1 });
      send({ kind: 'control:signal', signal: 'SIGUSR2' });
      send({ kind: 'ipc:tty-resize', cols: 119, rows: 42 });
    };
    Object.defineProperty(process.stdout, 'isTTY', { value: true });
    process.stdout.on('resize', () => {
      seen.push('resize');
      running();
    });
    for (const event of ['message', 'SIGUSR2', 'SIGWINCH', 'disconnect'])
      process.on(event, () => seen.push(event));
    await tick(); // A channel is read from the program's first loop turn on, as in Node.
    await new Promise<void>((resolve) => {
      running = resolve;
      parentSends();
    });
    expect(seen.splice(0)).toEqual(['message', 'SIGUSR2', 'resize', 'SIGWINCH']);
    process.on('exit', async () => {
      parentSends();
      send({ kind: 'ipc:tty-resize', cols: 80, rows: 24 });
      send({ kind: 'ipc:disconnect' });
      for (let i = 0; i < 3; i++) await tick();
    });
    await expect(exitNodeProcessAfterJobs(process)).rejects.toEqual(exitSignal(0));
    await tick();
    expect(seen).toEqual([]);
    expect(frames.at(-1)).toEqual({ kind: 'control:self-exit', code: 0 });
  });

  it("a throw of an 'exit' listener's job is reported, and ends the process with its status", async () => {
    const { process, frames, stderr, flush } = processWithControl();
    const realm = new EventTarget();
    installUnhandledErrorTrap(realm as unknown as Parameters<typeof installUnhandledErrorTrap>[0]);
    const error = new Error('job');
    process.on('exit', () => {
      process.exitCode = 4;
      queueMicrotask(() => {
        realm.dispatchEvent(Object.assign(new Event('error', { cancelable: true }), { error }));
      });
    });
    await expect(exitNodeProcessAfterJobs(process)).rejects.toEqual(exitSignal(4));
    await flush();
    expect(stderr.join('')).toContain('Error: job\n');
    expect(frames).toEqual([{ kind: 'control:self-exit', code: 4 }]);
  });

  it("a program dead of a signal still passes the terminal's size on to its children", async () => {
    const { process, send } = processWithControl();
    Object.defineProperty(process.stdout, 'isTTY', { value: true });
    // Where a child on this terminal listens (`bindChildTerminal`).
    const resized = new Promise((resolve) => process.stdout.on('resize', () => resolve('resized')));
    Object.defineProperty(realmRecord, KERNEL_PROCESS_SPEC_KEY, {
      value: { pid: process.pid },
      configurable: true,
    });
    try {
      send({ kind: 'control:signal', signal: 'SIGINT', pid: process.pid, dying: true });
      await vi.waitFor(() => expect(isGuestDead()).toBe(true));
      send({ kind: 'ipc:tty-resize', cols: 119, rows: 42 });
      await expect(Promise.race([resized, tick().then(tick)])).resolves.toBe('resized');
    } finally {
      for (const key of [KERNEL_PROCESS_SPEC_KEY, '__riftyGuestDeath__'])
        Reflect.deleteProperty(realmRecord, key);
    }
  });

  it('process.abort() takes back what the listeners catch, then ends the process', async () => {
    const parked = vi.fn((): never => {
      throw new Error('parked');
    });
    const { process, frames, flush } = processWithControl(parked);
    const heard = vi.fn();
    process.on('SIGABRT', heard);
    process.on('SIGIOT', heard);
    await flush();
    frames.length = 0;
    expect(() => process.abort()).toThrow('parked');
    await flush();
    expect(frames).toEqual([
      { kind: 'control:caught-signals', mask: 0 },
      { kind: 'control:self-signal', signal: 'SIGABRT' },
    ]);
    expect(heard).not.toHaveBeenCalled();
  });

  it.each([
    ['abort', 'SIGABRT', 0],
    ['kill', 'SIGTERM', 1],
  ] as const)(
    'process.%s() of itself, coverage measured: %s, files %i',
    async (how, signal, files) => {
      const { process, frames } = processWithControl(() => {
        throw new Error('parked');
      });
      const write = vi.fn(() =>
        expect(frames).not.toContainEqual({ kind: 'control:self-signal', signal }),
      );
      Object.assign(coverage, { of: process, process: { write, stop() {} } });
      try {
        expect(() =>
          how === 'abort' ? process.abort() : process.kill(process.pid, signal),
        ).toThrow('parked');
        expect([write.mock.calls.length, coverage.process]).toEqual([files, undefined]);
      } finally {
        Object.assign(coverage, { of: undefined, process: undefined });
      }
    },
  );

  it('process.abort() of a program already dead neither returns nor parks the realm its children use', async () => {
    const parked = vi.fn((): never => {
      throw new Error('parked');
    });
    const { process, frames, flush, send } = processWithControl(parked);
    Object.defineProperty(realmRecord, KERNEL_PROCESS_SPEC_KEY, {
      value: { pid: process.pid },
      configurable: true,
    });
    try {
      send({ kind: 'control:signal', signal: 'SIGINT', pid: process.pid, dying: true });
      await vi.waitFor(() => expect(isGuestDead()).toBe(true));
      await flush();
      frames.length = 0;
      expect(() => process.abort()).toThrow(
        expect.objectContaining({ code: 'RIFTY_PROCESS_EXIT' }),
      );
      await flush();
      expect(parked).not.toHaveBeenCalled();
      expect(frames).toEqual([]);
    } finally {
      for (const key of [KERNEL_PROCESS_SPEC_KEY, '__riftyGuestDeath__'])
        Reflect.deleteProperty(realmRecord, key);
    }
  });

  it("a program dead of a signal hears no 'beforeExit' when its loop drains, as Node", async () => {
    const { process, send } = processWithControl();
    const heard: string[] = [];
    process.on('beforeExit', () => heard.push('beforeExit'));
    Object.defineProperty(realmRecord, KERNEL_PROCESS_SPEC_KEY, {
      value: { pid: process.pid },
      configurable: true,
    });
    try {
      send({ kind: 'control:signal', signal: 'SIGINT', pid: process.pid, dying: true });
      await vi.waitFor(() => expect(isGuestDead()).toBe(true));
      await awaitDrain();
      expect(heard).toEqual([]);
    } finally {
      for (const key of [KERNEL_PROCESS_SPEC_KEY, '__riftyGuestDeath__'])
        Reflect.deleteProperty(realmRecord, key);
    }
  });

  // Node's loop runs the timers due when it goes on, then polls the signal; one not yet due runs after.
  for (const [timer, delay, order] of [
    ['due', 1, ['task', 'caught']],
    ['not yet due', 100, ['caught', 'task']],
  ] as const) {
    it(`a signal kept for an idle loop is read after the timer 'beforeExit' armed, if ${timer}`, async () => {
      const { process, send } = processWithControl();
      Object.defineProperty(process.stdout, 'isTTY', { value: true });
      const heard: string[] = [];
      const both = new Promise<void>((resolve) => {
        const hear = (what: string) => heard.push(what) === 2 && resolve();
        process.on('SIGTERM', () => hear('caught'));
        process.once('beforeExit', () => {
          riftySetTimeout(() => hear('task'), delay);
          clock.ahead += 2; // the listener's work took 2 ms
        });
      });
      const queue: Array<() => void> = [];
      const drained = awaitDrain({ scheduleMacrotask: (task) => queue.push(task) });
      // Frames come in order: the signal has come to the idle loop once the resize has.
      const resized = new Promise((resolve) => process.stdout.on('resize', resolve));
      send({ kind: 'control:signal', signal: 'SIGTERM' });
      send({ kind: 'ipc:tty-resize', cols: 80, rows: 24 });
      await resized;
      queue.shift()!();
      queue.shift()!(); // idle confirmed: 'beforeExit'
      await both;
      expect(heard).toEqual(order);
      while (queue.length > 0) queue.shift()!();
      await expect(drained).resolves.toBeUndefined();
    });
  }

  // What it waits on stops being due without running: it goes on, or the signal is never read.
  type Armed = ReturnType<typeof riftySetTimeout>;
  for (const [how, end, after] of [
    ['cleared', (timer: Armed) => riftyClearTimeout(timer), ['read']],
    ['refreshed', (timer: Armed) => timer.refresh(), ['read', 'timer']],
    [
      'skipped, its callback gone',
      (timer: Armed) => {
        timer._onTimeout = null;
      },
      ['read'],
    ],
  ] as const) {
    it(`a read kept for the timers due when the loop went on goes on once one is ${how}`, async () => {
      const heard: string[] = [];
      const timer = riftySetTimeout(() => heard.push('timer'), 1);
      clock.ahead += 2; // due
      afterDueTimers(() => heard.push('read'));
      await Promise.resolve();
      expect(heard).toEqual([]);
      end(timer);
      // Past the 1 ms host timer, which a skipped one waits for.
      await new Promise((resolve) => setTimeout(resolve, 5));
      riftyClearTimeout(timer);
      expect(heard).toEqual(after);
    });
  }

  it("a message and a disconnect that arrived before 'exit' do not reach a listener after it began", async () => {
    const { process, send } = processWithControl();
    const seen: string[] = [];
    process.on('exit', () => seen.push('exit'));
    const ended = new Promise<void>((resolve, reject) => {
      process.on('SIGUSR2', () => {
        // Both wait: Node reads the channel on loop turns only, and these listeners are new.
        for (const event of ['message', 'disconnect']) process.on(event, () => seen.push(event));
        expect(exitNodeProcessAfterJobs(process))
          .rejects.toEqual(exitSignal(0))
          .then(resolve, reject);
      });
    });
    send({ kind: 'ipc:message', payload: 1 });
    send({ kind: 'ipc:disconnect' });
    send({ kind: 'control:signal', signal: 'SIGUSR2' });
    await ended;
    for (let i = 0; i < 3; i++) await tick();
    expect(seen).toEqual(['exit']);
  });

  it("waits again for a rejection a job's rejection handler leaves", async () => {
    const { process, frames, flush } = processWithControl();
    const seen: unknown[] = [];
    const late = (reason: string): void => {
      setTimeout(() => handleRealmUnhandledRejection(reason, null), 0);
    };
    process.on('unhandledRejection', (reason) => {
      seen.push(reason);
      if (seen.length < 5) late(`r${seen.length}`);
      else process.exitCode = 6;
    });
    process.on('exit', () => late('r0'));
    await expect(exitNodeProcessAfterJobs(process)).rejects.toEqual(exitSignal(6));
    await flush();
    expect(seen).toEqual(['r0', 'r1', 'r2', 'r3', 'r4']);
    expect(frames).toEqual([{ kind: 'control:self-exit', code: 6 }]);
  });

  for (const end of [
    'natural',
    'listener threw',
    'reallyExit overridden',
    'before exit',
  ] as const) {
    it.each(['throw', 'rejection'])(
      `delivers a %s with no committed explicit end: ${end}`,
      (route) => {
        let seals = 0;
        const { process } = processWithControl(undefined, () => {
          seals++;
        });
        if (end === 'natural') {
          beginNodeProcessNaturalExit(process);
          expect(() => terminateNodeProcess(process, 0)).toThrow(exitSignal(0));
        }
        if (end === 'listener threw') {
          process.once('exit', () => {
            throw new Error('called off');
          });
          expect(() => process.exit(3)).toThrow('called off');
        }
        if (end === 'reallyExit overridden') {
          Object.defineProperty(process, 'reallyExit', { value: () => {} });
          process.exit(3);
        }
        const late = new Error('late');
        const report =
          route === 'throw'
            ? dispatchUncaughtException(late, 'uncaughtException')
            : dispatchUnhandledRejection(late, Promise.resolve());
        expect(report).toEqual({ kind: 'unhandled', error: late });
        expect(seals).toBe(0);
        if (end === 'before exit') {
          expect(() => process.exit(3)).toThrow(exitSignal(3));
          // The fatal was already dispatched. This explicit request cannot seal off its report.
          expect(seals).toBe(0);
          expect(terminateFatal(late)).toMatchObject({ exitCode: 1 });
        }
      },
    );
  }

  it('a later exit() after the first terminal neither re-emits exit nor re-requests exit', async () => {
    const { process, frames } = processWithControl();
    const seen: unknown[] = [];
    process.on('exit', (code: unknown) => seen.push(code));

    expect(() => process.exit(3)).toThrow(exitSignal(3));
    expect(() => process.exit(9)).toThrow();
    await tick();

    expect(seen).toEqual([3]);
    expect(frames).toEqual([{ kind: 'control:self-exit', code: 3 }]);
  });

  it.each(['a signal', 'reallyExit'])('%s ends it as exit() does: no later tick', async (end) => {
    const { process } = processWithControl();
    const seen: string[] = [];
    process.on('exit', () => seen.push('exit'));
    expect(isNodeProcessExiting(process)).toBe(false);
    process.nextTick(() => seen.push('tick before'));
    const ended = () =>
      end === 'a signal'
        ? process.kill(process.pid, 'SIGINT')
        : Reflect.apply(Reflect.get(process, 'reallyExit'), process, [130]);
    expect(ended).toThrow(exitSignal(130));
    expect(isNodeProcessExiting(process)).toBe(true);
    process.nextTick(() => seen.push('tick'));
    await tick();
    expect(seen).toEqual([]);
  });

  it('exit() inside an exit listener runs the listeners once and requests only its code', async () => {
    const { process, frames } = processWithControl();
    const seen: unknown[] = [];
    process.on('exit', (code: unknown) => {
      seen.push(code);
      process.exit(2);
    });
    process.on('exit', (code: unknown) => seen.push(`second:${String(code)}`));

    expect(() => process.exit(1)).toThrow(exitSignal(2));
    await tick();

    expect(seen).toEqual([1]);
    expect(frames).toEqual([{ kind: 'control:self-exit', code: 2 }]);
  });
});

// ADR-0445 fault row (observable-order): Node dies inside its fatal handler, so a
// no-listener rejection's status 1 is final at once — a later task's exit(0)
// (reviewer probe: `setTimeout(() => process.exit(0), 1)`) never overrides it.
describe('exit() from a dispatched error', () => {
  const park = (): never => {
    throw new Error('parked');
  };

  for (const mode of ['exit', 'reallyExit', 'cancel-only'] as const) {
    it(`a canceled realm report followed by ${mode} ends the process only by that exit`, async () => {
      let seals = 0;
      const { process, frames, flush } = processWithControl(park, () => {
        seals++;
      });
      const realm = new EventTarget();
      installUnhandledErrorTrap(
        realm as unknown as Parameters<typeof installUnhandledErrorTrap>[0],
      );
      realm.addEventListener('error', (event) => {
        event.preventDefault();
      });
      const queued =
        mode === 'cancel-only'
          ? Promise.resolve()
          : Promise.resolve().then(() => {
              if (mode === 'exit') process.exit(3);
              else Reflect.apply(Reflect.get(process, 'reallyExit'), process, [3]);
            });
      realm.dispatchEvent(
        Object.assign(new Event('error', { cancelable: true }), { error: new Error('canceled') }),
      );
      if (mode === 'cancel-only') {
        await queued;
        await Promise.resolve();
        await flush();
        expect(seals).toBe(0);
        expect(frames).toEqual([]);
      } else {
        await expect(queued).rejects.toThrow('parked');
        await Promise.resolve();
        await flush();
        expect(seals).toBe(1);
        expect(frames).toEqual([{ kind: 'control:self-exit', code: 3 }]);
      }
    });
  }

  for (const method of ['exit', 'reallyExit'] as const) {
    for (const ordering of [
      'cancel-after-exit',
      'second-listener-cancel',
      'cancel-after-two-exits',
      'cancel-between-two-exits',
      'mutated-exitCode',
      'cancel-before-exit',
      'uncanceled-after-exit',
    ] as const) {
      it(`same-dispatch ${method} with ${ordering} settles against final cancellation`, async () => {
        let seals = 0;
        const noOpPark = (() => {}) as unknown as () => never;
        const { process, frames, flush } = processWithControl(noOpPark, () => {
          seals++;
        });
        const realm = new EventTarget();
        installUnhandledErrorTrap(
          realm as unknown as Parameters<typeof installUnhandledErrorTrap>[0],
        );
        const invoke = (code: number) => {
          if (method === 'exit') process.exit(code);
          else Reflect.apply(Reflect.get(process, 'reallyExit'), process, [code]);
        };
        realm.addEventListener('error', (event) => {
          if (ordering === 'cancel-before-exit') {
            event.preventDefault();
            expect(() => invoke(3)).toThrow(exitSignal(3));
            return;
          }
          let caught: unknown;
          try {
            invoke(3);
          } catch (error) {
            caught = error;
          }
          expect(caught).toEqual(exitSignal(3));
          if (ordering === 'mutated-exitCode') {
            (caught as { exitCode: number }).exitCode = 9;
          }
          if (ordering === 'cancel-after-two-exits') {
            expect(() => invoke(9)).toThrow(exitSignal(9));
          }
          if (
            ordering === 'cancel-after-exit' ||
            ordering === 'cancel-after-two-exits' ||
            ordering === 'cancel-between-two-exits' ||
            ordering === 'mutated-exitCode'
          ) {
            event.preventDefault();
          }
          if (ordering === 'cancel-between-two-exits') {
            expect(() => invoke(9)).toThrow(exitSignal(9));
          }
        });
        if (ordering === 'second-listener-cancel') {
          realm.addEventListener('error', (event) => event.preventDefault());
        }
        realm.dispatchEvent(
          Object.assign(new Event('error', { cancelable: true }), { error: new Error('first') }),
        );
        await Promise.resolve();
        await Promise.resolve();
        await flush();
        expect(seals).toBe(1);
        expect(frames).toEqual([{ kind: 'control:self-exit', code: 3 }]);
      });
    }
  }
});

describe('fatal unhandled rejection (ADR-0445)', () => {
  it('an async explicit exit retains status without reporting an internal exit error', async () => {
    const native = spawnSync(execPath, ['-e', 'Promise.resolve().then(() => process.exit(1));'], {
      encoding: 'utf8',
    });
    expect(native.status).toBe(1);
    expect(native.stderr).toBe('');
    const { process, frames, stderr } = processWithControl();
    const pending = Promise.resolve().then(() => process.exit(1));
    const signal: unknown = await pending.catch((error: unknown) => error);
    const canceled = handleRealmUnhandledRejection(signal, pending);
    await tick();
    expect(frames).toEqual([{ kind: 'control:self-exit', code: native.status }]);
    expect(stderr.join('')).toBe(native.stderr);
    expect(canceled).toBe(true);
    await expect(awaitDrain()).rejects.toMatchObject({ code: 'RIFTY_PROCESS_EXIT', exitCode: 1 });
  });

  it('prints and requests status 1 at the trap; a later exit(0) requests nothing', async () => {
    const { process, frames, stderr } = processWithControl();
    const seen: unknown[] = [];
    process.on('exit', (code: unknown) => seen.push(code));
    const reason = new Error('V1');
    const promise = Promise.reject(reason);
    promise.catch(() => {});

    const canceled = handleRealmUnhandledRejection(reason, promise);
    expect(() => process.exit(0)).toThrow();
    await tick();

    expect(frames).toEqual([{ kind: 'control:self-exit', code: 1 }]);
    expect(seen).toEqual([1]);
    expect(stderr.join('')).toContain('Error: V1');
    expect(canceled).toBe(true);
    await expect(awaitDrain()).rejects.toMatchObject({ code: 'RIFTY_PROCESS_EXIT', exitCode: 1 });
  });

  // Node v24.16.0 (evidence §F): exit(2) in the fatal 'exit' listener → status 2,
  // no stderr; exit(0) before the rejection is seen → status 0, no stderr.
  it('an exit() inside the fatal exit listener owns the status and nothing prints', async () => {
    const { process, frames, stderr } = processWithControl();
    process.on('exit', () => process.exit(2));
    const reason = new Error('V7');
    const promise = Promise.reject(reason);
    promise.catch(() => {});

    handleRealmUnhandledRejection(reason, promise);
    await tick();

    expect(frames).toEqual([{ kind: 'control:self-exit', code: 2 }]);
    expect(stderr).toEqual([]);
    await expect(awaitDrain()).rejects.toMatchObject({ code: 'RIFTY_PROCESS_EXIT', exitCode: 2 });
  });

  // An in-process host (no-COI runBin) projects a declared gap from the fatal
  // failure; the recorded exit signal must still name it. A guest-owned exit
  // names nothing.
  it('the recorded fatal exit signal keeps the error it terminated for', async () => {
    processWithControl();
    const gap = new NotImplementedError('toolchain.threaded-wasm');
    const reason = new Error('WASI binding not found', { cause: gap });
    const promise = Promise.reject(reason);
    promise.catch(() => {});

    handleRealmUnhandledRejection(reason, promise);

    const signal = await awaitDrain().then(
      () => null,
      (error: unknown) => error,
    );
    expect(signal).toMatchObject({ code: 'RIFTY_PROCESS_EXIT', exitCode: 1 });
    expect((signal as Error).cause).toBe(reason);
  });

  it('a throwing uncaughtException listener exit keeps the listener error', () => {
    const { process } = processWithControl();
    const thrown = new NotImplementedError('child_process.execSync');
    process.on('uncaughtException', () => {
      throw thrown;
    });

    const outcome = dispatchUncaughtException(new Error('entry'), 'uncaughtException');

    expect(outcome).toMatchObject({
      kind: 'exited',
      signal: { code: 'RIFTY_PROCESS_EXIT', exitCode: 7 },
    });
    expect(outcome.kind === 'exited' && outcome.signal.cause).toBe(thrown);
  });

  it('a guest exit() in the fatal exit listener carries no fatal cause', async () => {
    const { process } = processWithControl();
    process.on('exit', () => process.exit(2));
    const reason = new Error('V9');
    const promise = Promise.reject(reason);
    promise.catch(() => {});

    handleRealmUnhandledRejection(reason, promise);

    const signal = await awaitDrain().then(
      () => null,
      (error: unknown) => error,
    );
    expect(signal).toMatchObject({ code: 'RIFTY_PROCESS_EXIT', exitCode: 2 });
    expect((signal as Error).cause).toBeUndefined();
  });

  it('a rejection seen after exit(0) prints nothing and keeps status 0', async () => {
    const { process, frames, stderr } = processWithControl();
    const reason = new Error('V8');
    const promise = Promise.reject(reason);
    promise.catch(() => {});

    expect(() => process.exit(0)).toThrow(exitSignal(0));
    handleRealmUnhandledRejection(reason, promise);
    await tick();

    expect(frames).toEqual([{ kind: 'control:self-exit', code: 0 }]);
    expect(stderr).toEqual([]);
    await expect(awaitDrain()).rejects.toMatchObject({ code: 'RIFTY_PROCESS_EXIT', exitCode: 0 });
  });
});

// ADR-0445 in-process host (no-COI command/runBin): no control port carries the
// exit request, so the drain is the only in-realm reader of the terminal. Node
// v24.16.0: a throwing listener exits 7 (never the natural exit's 0); an exit()
// inside a handler owns the status; a fresh invocation starts without it.
describe('in-process process without a control port (ADR-0445)', () => {
  function inProcess(): { readonly process: NodeProcess; readonly stderr: string[] } {
    const process = new NodeProcess();
    const stderr: string[] = [];
    setDefaultProcessOutputSink((_fd, bytes) => {
      stderr.push(new TextDecoder().decode(bytes));
    });
    setActiveNodeProcessBootstrap(process);
    return { process, stderr };
  }

  afterEach(() => {
    setDefaultProcessOutputSink(null);
    setActiveNodeProcessBootstrap(null);
  });

  it('a throwing uncaughtException listener settles the drain with status 7', async () => {
    const { process, stderr } = inProcess();
    process.on('uncaughtException', () => {
      throw new Error('LISTENER');
    });

    expect(handleRealmUncaughtError(new Error('timer'))).toBe(true);

    await expect(awaitDrain()).rejects.toMatchObject({
      code: 'RIFTY_PROCESS_EXIT',
      exitCode: 7,
    });
    expect(stderr.join('')).toContain('Error: LISTENER');
  });

  it('a listener throw for an unhandled rejection settles the drain with status 7', async () => {
    const { process } = inProcess();
    process.on('uncaughtException', () => {
      throw new Error('LISTENER');
    });
    const reason = new Error('rejected');
    const promise = Promise.reject(reason);
    promise.catch(() => {});

    expect(handleRealmUnhandledRejection(reason, promise)).toBe(true);

    await expect(awaitDrain()).rejects.toMatchObject({
      code: 'RIFTY_PROCESS_EXIT',
      exitCode: 7,
    });
  });

  it('an exit() inside a handler ends the loop with its status', async () => {
    const { process } = inProcess();
    process.on('uncaughtException', () => process.exit(4));

    expect(handleRealmUncaughtError(new Error('timer'))).toBe(true);

    await expect(awaitDrain()).rejects.toMatchObject({
      code: 'RIFTY_PROCESS_EXIT',
      exitCode: 4,
    });
  });

  it('a reset invocation drains without the previous terminal', async () => {
    const { process } = inProcess();
    expect(() => process.exit(3)).toThrow(exitSignal(3));

    resetNodeProcessExit(process);

    await expect(awaitDrain()).resolves.toBeUndefined();
  });
});

// Fault row (stale-state): an async caller of exit() rejects with the exit signal,
// and Chromium reports that rejection late. On a reused no-COI process it can land
// after the next invocation began; it must not end that invocation (Node's exit()
// never rejects a caller).
describe('stale exit signal on a reused process', () => {
  it('ignores an earlier invocation exit signal and keeps the current one', async () => {
    const { process, frames } = processWithControl();
    let stale: unknown;
    try {
      process.exit(1);
    } catch (signal) {
      stale = signal;
    }
    await tick();
    resetKeepalive();
    resetNodeProcessExit(process);
    frames.length = 0;

    const promise = Promise.reject(stale);
    promise.catch(() => {});
    expect(handleRealmUnhandledRejection(stale, promise)).toBe(true);
    await tick();
    expect(frames).toEqual([]);
    await expect(awaitDrain({ capMs: 1_000 })).resolves.toBeUndefined();

    let current: unknown;
    try {
      process.exit(4);
    } catch (signal) {
      current = signal;
    }
    const pending = Promise.reject(current);
    pending.catch(() => {});
    handleRealmUnhandledRejection(current, pending);
    await expect(awaitDrain({ capMs: 1_000 })).rejects.toMatchObject({ exitCode: 4 });
  });

  it('drops an earlier invocation exit signal recorded before the reset', async () => {
    const { process } = processWithControl();
    let stale: unknown;
    try {
      process.exit(1);
    } catch (signal) {
      stale = signal;
    }
    const promise = Promise.reject(stale);
    promise.catch(() => {});
    // Late report lands after the run ended, before the next invocation resets.
    handleRealmUnhandledRejection(stale, promise);
    await tick();
    resetNodeProcessExit(process);

    expect(takeUnhandledRejection()).toBeNull();
    handleRealmUnhandledRejection(stale, promise);
    await expect(awaitDrain({ capMs: 1_000 })).resolves.toBeUndefined();
  });

  it('the drain itself skips an exit signal recorded before the reset', async () => {
    const { process } = processWithControl();
    let stale: unknown;
    try {
      process.exit(1);
    } catch (signal) {
      stale = signal;
    }
    const promise = Promise.reject(stale);
    promise.catch(() => {});
    handleRealmUnhandledRejection(stale, promise);
    await tick();
    resetNodeProcessExit(process);

    await expect(awaitDrain({ capMs: 1_000 })).resolves.toBeUndefined();
  });
});

describe('a second uncaught error after a fatal began (PR #486 round 6)', () => {
  it('is delivered on a control port: only a terminal ends that process (a throwing stack getter hung it)', () => {
    const { process } = processWithControl();
    expect(dispatchUncaughtException(new Error('first'), 'uncaughtException').kind).toBe(
      'unhandled',
    );
    expect(dispatchUncaughtException(new Error('second'), 'uncaughtException').kind).toBe(
      'unhandled',
    );
    expect(() => process.exit()).toThrow(exitSignal(1));
  });

  it('is taken silently where the drain ends the process: the first one’s report is printed', () => {
    const process = new NodeProcess();
    setActiveNodeProcessBootstrap(process);
    try {
      dispatchUncaughtException(new Error('first'), 'uncaughtException');
      expect(dispatchUncaughtException(new Error('second'), 'uncaughtException').kind).toBe(
        'handled',
      );
      // A new program on the same process (a consumer's second `runNodeEntry`): its own first.
      forgetNodeProcessFatal();
      expect(dispatchUncaughtException(new Error('next'), 'uncaughtException').kind).toBe(
        'unhandled',
      );
    } finally {
      setActiveNodeProcessBootstrap(null);
    }
  });
});

// ADR-0340 (#635 queue red; browser carrier `kernel-process-terminal-drain-real-worker.spec.ts`
// "canceling a real Chromium Worker global error…"): rifty's realm trap begins the fatal before a
// guest listener after it can cancel the report. A canceled report ends nothing: a timer due beside
// the error still runs. Any report of that fatal left uncanceled ends it: the timer runs never; a
// later error after a canceled one is a fatal of its own (#635 fix review rounds 1–3).
describe('a guest-canceled realm error report (ADR-0340)', () => {
  type Trapped = Parameters<typeof installUnhandledErrorTrap>[0];
  const a = new Error('a');
  const rows: readonly (readonly [string, readonly (readonly [unknown, boolean])[], boolean])[] = [
    ['its report canceled', [[a, true]], true],
    ['its report not canceled', [[a, false]], false],
    [
      'a later error canceled',
      [
        [a, false],
        [new Error('b'), true],
      ],
      false,
    ],
    [
      'canceled, a later error not',
      [
        [a, true],
        [new Error('b'), false],
      ],
      false,
    ],
    [
      'canceled, a later error canceled too',
      [
        [a, true],
        [new Error('b'), true],
      ],
      true,
    ],
    [
      'the same error again, canceled',
      [
        [a, false],
        [a, true],
      ],
      false,
    ],
    [
      'the same primitive again, canceled',
      [
        ['p', false],
        ['p', true],
      ],
      false,
    ],
  ];
  const fixtures = {
    'control port': () => void processWithControl(),
    'drain-only': () => setActiveNodeProcessBootstrap(new NodeProcess()),
  };

  afterEach(() => {
    setActiveNodeProcessBootstrap(null);
  });

  function trappedRealm(cancels: readonly boolean[]): EventTarget {
    const realm = new EventTarget();
    installUnhandledErrorTrap(realm as unknown as Trapped);
    let seen = 0;
    realm.addEventListener('error', (event) => {
      if (cancels[seen++] === true) event.preventDefault();
    });
    return realm;
  }

  function report(realm: EventTarget, error: unknown): void {
    realm.dispatchEvent(Object.assign(new Event('error', { cancelable: true }), { error }));
  }

  for (const [host, setUp] of Object.entries(fixtures)) {
    for (const [label, reports, runs] of rows) {
      it(`${host}, ${label}: a timer due beside it ${runs ? 'runs' : 'never runs'}`, async () => {
        setUp();
        const realm = trappedRealm(reports.map(([, cancel]) => cancel));
        const ran: string[] = [];
        riftySetTimeout(() => ran.push('timer'), 1);
        // One checkpoint: every report is dispatched before the first one's check runs.
        for (const [error] of reports) report(realm, error);
        await tick();
        expect(ran).toEqual(runs ? ['timer'] : []);
      });
    }
  }

  // A guest's own `dispatchEvent` inside its listener (Chromium dispatches no nested report:
  // `reportError` or a throw there reaches the Worker's `onerror` only, probe #635). The event
  // phase is Chromium's: in dispatch until the last listener returned (Node's reads 0 after the first).
  for (const [host, setUp] of Object.entries(fixtures)) {
    it(`${host}, canceled, then a nested error canceled too: a timer due beside it runs`, async () => {
      setUp();
      const realm = new EventTarget();
      installUnhandledErrorTrap(realm as unknown as Trapped);
      const nested = (error: Error): Event => {
        let phase = 2;
        const event = Object.assign(new Event('error', { cancelable: true }), { error });
        Object.defineProperty(event, 'eventPhase', { get: () => phase });
        realm.dispatchEvent(event);
        phase = 0;
        return event;
      };
      let depth = 0;
      realm.addEventListener('error', (event) => {
        event.preventDefault();
        if (depth++ === 0) nested(new Error('inner'));
      });
      const ran: string[] = [];
      riftySetTimeout(() => ran.push('timer'), 1);
      nested(a);
      await tick();
      expect(ran).toEqual(['timer']);
    });
  }

  it("an exit() whose 'exit' listener reported a fatal, then threw: the fatal stands", async () => {
    const { process } = processWithControl();
    const realm = trappedRealm([false]);
    process.on('exit', () => {
      report(realm, new Error('inner'));
      throw new Error('outer');
    });
    const ran: string[] = [];
    riftySetTimeout(() => ran.push('timer'), 1);
    expect(() => process.exit(0)).toThrow('outer');
    await tick();
    expect(ran).toEqual([]);
  });
});

it('numbers the rejections of each program from 1 (`--unhandled-rejections=warn`)', () => {
  const process = processWithControl().process;
  installNodeStartupOptions(new Map([['--unhandled-rejections', 'warn']]));
  const told: string[] = [];
  process.emitWarning = (warning: unknown) => void told.push(String(warning).slice(-4));
  try {
    for (const program of ['first', 'second']) {
      dispatchUnhandledRejection(program, Promise.resolve());
      dispatchUnhandledRejection(program, Promise.resolve());
      resetNodeProcessExit(process);
    }
  } finally {
    installNodeStartupOptions(new Map());
  }
  expect(told).toEqual(['irst', ': 1)', 'irst', ': 2)', 'cond', ': 1)', 'cond', ': 2)']);
});
