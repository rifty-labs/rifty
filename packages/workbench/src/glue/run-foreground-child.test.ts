import { WorkerInput } from '@riftydev/kernel/internal';
import {
  type CommandContext,
  Shell,
  type ShellCommand,
  type StdinReader,
  TerminalLineDiscipline,
} from '@riftydev/shell';
import { describe, expect, it, vi } from 'vitest';
import { ForegroundPrograms, STOP_GRACE_MS } from './foreground-programs.ts';
import { runForegroundChild } from './run-foreground-child.ts';
import { runCapturedShellCommand } from './run-nested-shell-command.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function foregroundHarness(
  faults: {
    readonly stdin?: Error;
    readonly kill?: Error | false;
    readonly exitOnKill?: readonly [code: number | null, signal: string | null];
  } = {},
) {
  const listeners = new Map<string, Array<(value?: unknown) => void>>();
  const stdoutListeners: Array<(chunk: unknown) => void> = [];
  const stderrListeners: Array<(chunk: unknown) => void> = [];
  const ttyModeListeners: Array<(raw: boolean | 'start' | 'reset', pid?: number) => void> = [];
  // The child's real kernel pipe; `guest` reads it as the child's runtime does (kernel.stdin RPC).
  let notified = 0;
  const input = new WorkerInput(() => {
    notified++;
  });
  const emitExit = (code: number | null, signal: string | null = null): void => {
    for (const listener of listeners.get('exit') ?? []) {
      (listener as (...args: unknown[]) => void)(code, signal);
    }
    input.close(); // the kernel's teardown disposes the binding
  };
  const kill = vi.fn((_signal?: string) => {
    if (faults.exitOnKill) emitExit(...faults.exitOnKill);
    if (faults.kill instanceof Error) throw faults.kill;
    return faults.kill ?? true;
  });
  const resize = vi.fn((_cols: number, _rows: number) => true);
  const attachStdin = vi.fn((source: StdinReader, fail: (error: unknown) => void) => {
    if (faults.stdin) throw faults.stdin;
    return input.attach(source, fail);
  });
  const handle = {
    stdout: () => ({
      on: (_event: 'data', listener: (chunk: unknown) => void) => stdoutListeners.push(listener),
    }),
    stderr: () => ({
      on: (_event: 'data', listener: (chunk: unknown) => void) => stderrListeners.push(listener),
    }),
    attachStdin,
    on(event: 'exit' | 'message', listener: (value?: unknown) => void) {
      const current = listeners.get(event) ?? [];
      current.push(listener);
      listeners.set(event, current);
    },
    resize,
    onTtyMode(listener: (raw: boolean | 'start' | 'reset', pid?: number) => void) {
      ttyModeListeners.push(listener);
    },
    kill,
    /** No listener: the default action. */
    signalTree: vi.fn((signal: string) => kill(signal)),
  };
  const guest = {
    /** A flowing stream's poll: bytes, or `null` and its demand stands. */
    poll: (length = 65_536): Uint8Array | null => input.read(length, false) as Uint8Array | null,
    /** `fs.readSync(0)`: blocks until bytes or EOF. */
    readSync: (length = 65_536): Promise<Uint8Array> =>
      Promise.resolve(input.read(length, true) as Uint8Array | Promise<Uint8Array>),
    /** readStop / pause. */
    unwant: () => input.unwant(),
    notified: () => notified,
  };
  return {
    handle,
    input,
    guest,
    attachStdin,
    kill,
    resize,
    emitStdout(chunk: unknown) {
      for (const listener of stdoutListeners) listener(chunk);
    },
    emitStderr(chunk: unknown) {
      for (const listener of stderrListeners) listener(chunk);
    },
    emitTtyMode(raw: boolean | 'start' | 'reset', pid?: number) {
      for (const listener of ttyModeListeners) listener(raw, pid);
    },
    emitPeerError(error: Error) {
      for (const listener of listeners.get('peererror') ?? []) listener(error);
    },
    emitExit,
    attachedExit: () => listeners.has('exit'),
  };
}

function context(
  stdin: CommandContext['stdin'],
  overrides: Partial<CommandContext> = {},
): CommandContext {
  return {
    cwd: '/workspace',
    env: {},
    stdout: { write: () => {} },
    stderr: { write: () => {} },
    stdin,
    ...overrides,
  };
}

const settledOr = <T>(promise: Promise<T>, pending: T): Promise<T> =>
  Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(pending), 50))]);

// ADR-0198: the driver delivers bytes to the writer. Observe decoded text at Shell.onChunk.
function displayedChild() {
  const h = foregroundHarness();
  const shell = new Shell();
  shell.registerCommand('child', (_args, ctx) => runForegroundChild(h.handle, ctx));
  const output: string[] = [];
  const bytes: [string, Uint8Array][] = [];
  const run = shell.run('child', {
    onChunk: (text, stream) => output.push(`${stream}:${text}`),
    onOutput: (chunk, stream) => bytes.push([stream, chunk]),
  });
  return { ...h, output, bytes, run };
}

describe('foreground child output', () => {
  it('keeps both streams byte-exact when the producer reuses a view', async () => {
    const h = displayedChild();
    const buffer = Buffer.from([0, 0xff, 0]);
    h.emitStdout(buffer.subarray(1, 2));
    buffer[1] = 0xfe;
    h.emitStderr(new DataView(buffer.buffer, buffer.byteOffset + 1, 1));
    buffer.fill(0);
    h.emitExit(0);
    await expect(h.run).resolves.toMatchObject({ stdout: '�', stderr: '�' });
    expect(h.bytes).toEqual([
      ['stdout', new Uint8Array([0xff])],
      ['stderr', new Uint8Array([0xfe])],
    ]);
  });

  it('decodes split UTF-8 independently per output stream and flushes tails at exit', async () => {
    const h = displayedChild();
    h.emitStdout(new Uint8Array([0xe2, 0x82]));
    h.emitStderr(encoder.encode('middle'));
    expect(h.output).toEqual(['stderr:middle']);
    h.emitStdout(new Uint8Array([0xac]));
    h.emitStderr(new Uint8Array([0xe2]));
    expect(h.output).toEqual(['stderr:middle', 'stdout:€']);
    h.emitExit(0);
    await expect(h.run).resolves.toMatchObject({
      exit: { code: 0, signal: null },
      stderr: 'middle�',
    });
    expect(h.output).toEqual(['stderr:middle', 'stdout:€', 'stderr:�']);
  });

  it('flushes an incomplete stdout character before a later stderr character', async () => {
    const h = displayedChild();
    h.emitStdout(new Uint8Array([0x61, 0xf0]));
    h.emitStderr(new Uint8Array([0xe2]));
    h.emitStdout(new Uint8Array([0x9f, 0x92]));
    h.emitExit(0);
    await expect(h.run).resolves.toMatchObject({ stdout: 'a�', stderr: '�' });
    expect(h.output).toEqual(['stdout:a', 'stdout:�', 'stderr:�']);
  });

  it('flushes reversed incomplete UTF-8 stream tails in admission order', async () => {
    const h = displayedChild();
    h.emitStderr(new Uint8Array([0xe2]));
    h.emitStdout(new Uint8Array([0xe2]));
    h.emitStderr(new Uint8Array([0x82]));
    h.emitExit(0);
    await expect(h.run).resolves.toMatchObject({ exit: { code: 0, signal: null } });
    expect(h.output).toEqual(['stderr:�', 'stdout:�']);
  });

  it('flushes incomplete UTF-8 stream tails in admission order before peer failure', async () => {
    const h = displayedChild();
    h.emitStderr(new Uint8Array([0xe2]));
    h.emitStdout(new Uint8Array([0xf0]));
    h.emitPeerError(new Error('worker peer failed'));
    await expect(h.run).rejects.toThrow('worker peer failed');
    expect(h.output).toEqual(['stderr:�', 'stdout:�']);
  });
});

describe('foreground child stdin pump', () => {
  it('preserves the exact signal-only child exit instead of projecting it to success', async () => {
    const h = foregroundHarness();
    const run = runForegroundChild(h.handle, context(undefined));

    h.emitExit(null, 'SIGTERM');

    await expect(run).resolves.toEqual({ code: null, signal: 'SIGTERM' });
  });

  it("moves source chunks in order on the child's reads and ends its stdin at source EOF", async () => {
    const h = foregroundHarness();
    const chunks: Array<Uint8Array | null> = [encoder.encode('one'), encoder.encode('two'), null];
    const run = runForegroundChild(h.handle, context({ read: async () => chunks.shift() ?? null }));

    try {
      expect(decoder.decode(await h.guest.readSync())).toBe('one');
      expect(decoder.decode(await h.guest.readSync())).toBe('two');
      expect(await h.guest.readSync()).toEqual(new Uint8Array());
      expect(await h.guest.readSync()).toEqual(new Uint8Array());
    } finally {
      h.emitExit(0);
      await run;
    }
  });

  it('reads the source only while the child reads, one read at a time', async () => {
    const h = foregroundHarness();
    const chunks: Array<Uint8Array | null> = [encoder.encode('one'), encoder.encode('two'), null];
    const read = vi.fn(async (_signal?: AbortSignal, _length?: number) => chunks.shift() ?? null);
    const run = runForegroundChild(h.handle, context({ read }));

    try {
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(read).not.toHaveBeenCalled();
      expect(decoder.decode(await h.guest.readSync(2))).toBe('on');
      expect(read).toHaveBeenCalledOnce();
      expect(read.mock.calls[0]?.[1]).toBe(2);
      // The source gave more than asked: the rest is this child's, read without a second source read.
      expect(decoder.decode(h.guest.poll() ?? new Uint8Array())).toBe('e');
      expect(read).toHaveBeenCalledOnce();
      expect(decoder.decode(await h.guest.readSync())).toBe('two');
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      h.emitExit(0);
      await run;
    }
  });

  it('withdraws the source read pending for a child that exits', async () => {
    const h = foregroundHarness();
    const pending = deferred<Uint8Array | null>();
    let signal: AbortSignal | undefined;
    const read = vi.fn((given?: AbortSignal) => {
      signal = given;
      return pending.promise;
    });
    const run = runForegroundChild(h.handle, context({ read }));

    expect(h.guest.poll()).toBe(null);
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    expect(signal?.aborted).toBe(false);
    h.emitExit(0);
    await expect(run).resolves.toEqual({ code: 0, signal: null });
    expect(signal?.aborted).toBe(true);
  });

  it('forwards current and live terminal dimensions and unsubscribes on exit', async () => {
    const h = foregroundHarness();
    const unsubscribe = vi.fn();
    let onResize: ((size: { cols: number; rows: number }) => void) | undefined;
    const run = runForegroundChild(
      h.handle,
      context(undefined, {
        isTTY: true,
        terminal: {
          current: () => ({ cols: 80, rows: 24 }),
          subscribe(listener) {
            onResize = listener;
            return unsubscribe;
          },
        },
      }),
    );

    expect(h.resize).toHaveBeenCalledWith(80, 24);
    onResize?.({ cols: 120, rows: 40 });
    expect(h.resize).toHaveBeenLastCalledWith(120, 40);

    h.emitExit(0);
    await expect(run).resolves.toEqual({ code: 0, signal: null });
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('unbinds terminal resize immediately on abort and stays unbound through exit', async () => {
    const h = foregroundHarness();
    const abort = new AbortController();
    const unsubscribe = vi.fn();
    let onResize: ((size: { cols: number; rows: number }) => void) | undefined;
    const run = runForegroundChild(
      h.handle,
      context(undefined, {
        signal: abort.signal,
        isTTY: true,
        terminal: {
          current: () => ({ cols: 80, rows: 24 }),
          subscribe(listener) {
            onResize = listener;
            return unsubscribe;
          },
        },
      }),
    );

    expect(h.resize).toHaveBeenCalledTimes(1);
    abort.abort();
    expect(h.kill).toHaveBeenCalledWith('SIGTERM');
    expect(unsubscribe).toHaveBeenCalledOnce();

    onResize?.({ cols: 120, rows: 40 });
    expect(h.resize).toHaveBeenCalledTimes(1);

    h.emitExit(null, 'SIGTERM');
    await expect(run).resolves.toEqual({ code: null, signal: 'SIGTERM' });
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('never binds terminal resize for a pre-aborted run whose kill exits later', async () => {
    const h = foregroundHarness({ stdin: new Error('closed stdin accessor') });
    const abort = new AbortController();
    abort.abort();
    const current = vi.fn(() => ({ cols: 80, rows: 24 }));
    const subscribe = vi.fn(() => () => {});
    const run = runForegroundChild(
      h.handle,
      context(
        { read: async () => new Uint8Array([1]) },
        {
          signal: abort.signal,
          isTTY: true,
          terminal: { current, subscribe },
        },
      ),
    );

    expect(h.kill).toHaveBeenCalledWith('SIGTERM');
    expect(current).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    expect(h.resize).not.toHaveBeenCalled();
    expect(h.attachStdin).not.toHaveBeenCalled();

    h.emitExit(null, 'SIGTERM');
    await expect(run).resolves.toEqual({ code: null, signal: 'SIGTERM' });
  });

  it('keeps an exit emitted synchronously by abort-time kill as the terminal outcome', async () => {
    const abort = new AbortController();
    abort.abort();
    const h = foregroundHarness({ exitOnKill: [null, 'SIGTERM'] });
    const onExit = vi.fn();

    const run = runForegroundChild(h.handle, context(undefined, { signal: abort.signal }), {
      onExit,
    });

    await expect(run).resolves.toEqual({ code: null, signal: 'SIGTERM' });
    expect(h.kill).toHaveBeenCalledOnce();
    expect(onExit).toHaveBeenCalledOnce();
  });

  it('a natural exit that wins the abort race never sends kill', async () => {
    const h = foregroundHarness();
    const abort = new AbortController();
    const onExit = vi.fn();
    const run = runForegroundChild(h.handle, context(undefined, { signal: abort.signal }), {
      onExit,
    });

    h.emitExit(7);
    abort.abort();

    await expect(run).resolves.toEqual({ code: 7, signal: null });
    expect(h.kill).not.toHaveBeenCalled();
    expect(onExit).toHaveBeenCalledOnce();
  });

  it.each([
    ['throws', new Error('kill failed'), 'kill failed'],
    ['returns false', false, 'foreground child closed without an exit event'],
  ] as const)(
    'abort-time kill that %s rejects terminally without waiting for an exit event',
    async (_phase, killFault, expected) => {
      const h = foregroundHarness({ kill: killFault });
      const abort = new AbortController();
      const onExit = vi.fn();
      const run = runForegroundChild(h.handle, context(undefined, { signal: abort.signal }), {
        onExit,
      });
      const outcome = run.then(
        () => 'resolved',
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );

      abort.abort();

      expect(await settledOr(outcome, 'pending')).toBe(expected);
      expect(onExit).not.toHaveBeenCalled();

      h.emitExit(null, 'SIGTERM');
      expect(await outcome).toBe(expected);
      expect(onExit).toHaveBeenCalledOnce();
      h.emitExit(null, 'SIGTERM');
      expect(onExit).toHaveBeenCalledOnce();
    },
  );

  it('stdin failure plus kill throw rejects both faults without waiting for exit', async () => {
    const h = foregroundHarness({ kill: new Error('kill failed') });
    const run = runForegroundChild(
      h.handle,
      context({ read: async () => Promise.reject(new Error('stdin source failed')) }),
    );
    const outcome = run.then(
      () => 'resolved' as const,
      (error: unknown) => error,
    );
    expect(h.guest.poll()).toBe(null);

    const error = await settledOr<unknown>(outcome, 'pending');

    expect(error).toBeInstanceOf(AggregateError);
    expect(
      (error as AggregateError).errors.map((fault) =>
        fault instanceof Error ? fault.message : String(fault),
      ),
    ).toEqual(['stdin source failed', 'kill failed']);
  });

  it('still kills and settles on exit when abort-time resize cleanup fails', async () => {
    const h = foregroundHarness();
    let onAbort: (() => void) | undefined;
    const signal = {
      aborted: false,
      addEventListener: (_event: 'abort', listener: () => void) => {
        onAbort = listener;
      },
      removeEventListener: vi.fn(),
    } as unknown as AbortSignal;
    const unsubscribe = vi.fn(() => {
      throw new Error('resize unsubscribe failed');
    });
    const run = runForegroundChild(
      h.handle,
      context(undefined, {
        signal,
        isTTY: true,
        terminal: {
          current: () => ({ cols: 80, rows: 24 }),
          subscribe: () => unsubscribe,
        },
      }),
    );

    expect(() => onAbort?.()).not.toThrow();
    expect(h.kill).toHaveBeenCalledWith('SIGTERM');

    h.emitExit(1);
    await expect(run).rejects.toThrow('resize unsubscribe failed');
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('rejects and runs kill/exit cleanup once when the stdin source fails', async () => {
    const h = foregroundHarness();
    const onExit = vi.fn();
    const unsubscribe = vi.fn();
    const run = runForegroundChild(
      h.handle,
      context(
        { read: async () => Promise.reject(new Error('stdin source failed')) },
        {
          isTTY: true,
          terminal: {
            current: () => ({ cols: 80, rows: 24 }),
            subscribe: () => unsubscribe,
          },
        },
      ),
      { onExit },
    );

    const outcome = run.then(
      () => 'resolved' as const,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    expect(h.guest.poll()).toBe(null);
    await vi.waitFor(() => expect(h.kill).toHaveBeenCalledWith('SIGTERM'));
    expect(await settledOr(outcome, 'pending')).toBe('pending');
    expect(onExit).not.toHaveBeenCalled();
    expect(unsubscribe).not.toHaveBeenCalled();

    h.emitExit(1);
    await expect(run).rejects.toThrow('stdin source failed');
    expect(onExit).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});

describe('foreground child terminal mode (ADR-0619)', () => {
  const terminal = () => {
    const echoed: string[] = [];
    const tty = new TerminalLineDiscipline({
      echo: (text) => echoed.push(text),
      signal: (signal) => echoed.push(`<${signal}>`),
      refuse: (message) => echoed.push(message),
    });
    return { tty, echoed };
  };
  const ctxFor = (tty: TerminalLineDiscipline) => context(tty, { terminalInput: tty });

  it('applies the raw mode the child asks for and restores cooked at its exit', async () => {
    const h = foregroundHarness();
    const { tty, echoed } = terminal();
    const run = runForegroundChild(h.handle, ctxFor(tty));
    h.emitTtyMode(true);
    expect(tty.raw).toBe(true);
    tty.write(encoder.encode('\x03'), () => {});
    expect([...(await h.guest.readSync())]).toEqual([3]);
    expect(echoed).toEqual([]);
    h.emitExit(0);
    await expect(run).resolves.toEqual({ code: 0, signal: null });
    expect(tty.raw).toBe(false);
  });

  it('restores cooked when a raw child dies without an exit (peer failure)', async () => {
    const h = foregroundHarness();
    const { tty } = terminal();
    const run = runForegroundChild(h.handle, ctxFor(tty));
    h.emitTtyMode(true);
    h.emitPeerError(new Error('worker peer failed'));
    await expect(run).rejects.toThrow('worker peer failed');
    expect(tty.raw).toBe(false);
  });

  it('restores cooked when a raw child is killed by a signal', async () => {
    const h = foregroundHarness();
    const { tty } = terminal();
    const run = runForegroundChild(h.handle, ctxFor(tty));
    h.emitTtyMode(true);
    h.emitExit(null, 'SIGTERM');
    await expect(run).resolves.toEqual({ code: null, signal: 'SIGTERM' });
    expect(tty.raw).toBe(false);
  });

  it('restores the raw mode it was spawned in, and ignores a mode frame after exit', async () => {
    const h = foregroundHarness();
    const { tty } = terminal();
    tty.setRaw(true);
    const run = runForegroundChild(h.handle, ctxFor(tty));
    h.emitTtyMode(false);
    expect(tty.raw).toBe(false);
    h.emitExit(0);
    await run;
    expect(tty.raw).toBe(true);
    h.emitTtyMode(false);
    expect(tty.raw).toBe(true);
  });

  // A descendant's frames arrive relayed with its pid. Node 24.16.0 under a PTY
  // (rifty-npm-pnpm-research/terminal-tty/inherit): its exit restores the mode from its start,
  // changed or not (`node-child-reset-start.txt`); its setRawMode(false) the mode from before its
  // raw (`node-child-raw-false-orig.txt`, `node-root-false-after-kill.txt`).
  it("restores a descendant's mode from its start at its reset, changed or not", async () => {
    const h = foregroundHarness();
    const { tty } = terminal();
    const run = runForegroundChild(h.handle, ctxFor(tty));
    h.emitTtyMode('start', 7);
    h.emitTtyMode(true);
    h.emitTtyMode('reset', 7);
    expect(tty.raw).toBe(false);
    h.emitTtyMode('start', 9);
    h.emitTtyMode(true, 9);
    h.emitTtyMode('reset', 9);
    expect(tty.raw).toBe(false);
    // Reset once: a second (or one for a pid that never started) changes nothing.
    h.emitTtyMode('reset', 9);
    h.emitTtyMode('reset', 8);
    expect(tty.raw).toBe(false);
    h.emitExit(0);
    await run;
    expect(tty.raw).toBe(false);
  });

  it("restores a descendant's start mode, raw, when its parent was raw at its start", async () => {
    const h = foregroundHarness();
    const { tty } = terminal();
    const run = runForegroundChild(h.handle, ctxFor(tty));
    h.emitTtyMode(true);
    h.emitTtyMode('start', 7);
    h.emitTtyMode(true, 7);
    h.emitTtyMode('reset', 7);
    expect(tty.raw).toBe(true);
    h.emitExit(0);
    await run;
    expect(tty.raw).toBe(false);
  });

  it("restores the mode from before a process's raw at its setRawMode(false)", async () => {
    const h = foregroundHarness();
    const { tty } = terminal();
    const run = runForegroundChild(h.handle, ctxFor(tty));
    h.emitTtyMode(true);
    h.emitTtyMode('start', 7);
    h.emitTtyMode(true, 7);
    h.emitTtyMode(false, 7);
    expect(tty.raw).toBe(true);
    h.emitTtyMode(false);
    expect(tty.raw).toBe(false);
    h.emitExit(0);
    await run;
  });

  it('keeps each process its own saved modes, as Node keeps them per process', async () => {
    const h = foregroundHarness();
    const { tty } = terminal();
    const run = runForegroundChild(h.handle, ctxFor(tty));
    h.emitTtyMode('start', 7);
    h.emitTtyMode(true, 7);
    h.emitTtyMode('start', 9);
    h.emitTtyMode('reset', 7);
    expect(tty.raw).toBe(false);
    h.emitTtyMode('reset', 9);
    expect(tty.raw).toBe(true);
    h.emitExit(0);
    await run;
    expect(tty.raw).toBe(false);
  });

  it('leaves the terminal raw after a descendant dies unreset, until the root exits', async () => {
    const h = foregroundHarness();
    const { tty } = terminal();
    const run = runForegroundChild(h.handle, ctxFor(tty));
    // A SIGKILLed grandchild: its parent relays no reset.
    h.emitTtyMode('start', 7);
    h.emitTtyMode(true, 7);
    tty.write(encoder.encode('x'), () => {});
    expect([...(await h.guest.readSync())]).toEqual([120]);
    expect(tty.raw).toBe(true);
    // The root's own raw then cooked: back to the raw it found (node-root-false-after-kill.txt).
    h.emitTtyMode(true);
    h.emitTtyMode(false);
    expect(tty.raw).toBe(true);
    h.emitExit(0);
    await run;
    expect(tty.raw).toBe(false);
  });

  it('ignores a relayed frame or reset arriving after the root exit', async () => {
    const h = foregroundHarness();
    const { tty } = terminal();
    const run = runForegroundChild(h.handle, ctxFor(tty));
    h.emitTtyMode('start', 7);
    h.emitTtyMode(true, 7);
    h.emitExit(0);
    await run;
    expect(tty.raw).toBe(false);
    h.emitTtyMode(true, 7);
    h.emitTtyMode('start', 9);
    h.emitTtyMode(true, 9);
    expect(tty.raw).toBe(false);
    tty.setRaw(true);
    h.emitTtyMode('reset', 7);
    expect(tty.raw).toBe(true);
  });

  it('restores cooked when the root dies by peer failure while a descendant is raw', async () => {
    const h = foregroundHarness();
    const { tty } = terminal();
    const run = runForegroundChild(h.handle, ctxFor(tty));
    h.emitTtyMode('start', 7);
    h.emitTtyMode(true, 7);
    h.emitPeerError(new Error('worker peer failed'));
    await expect(run).rejects.toThrow('worker peer failed');
    expect(tty.raw).toBe(false);
  });

  it('cooked ^C interrupts even while the child does not read', async () => {
    const h = foregroundHarness();
    const { tty, echoed } = terminal();
    void runForegroundChild(h.handle, ctxFor(tty)).catch(() => {});
    tty.write(encoder.encode('line\r'), () => {});
    expect(decoder.decode(await h.guest.readSync())).toBe('line\n');
    tty.write(encoder.encode('more\x03'), () => {});
    // n_tty's isig drops the write's unflushed echo: Node under a PTY shows only `^C`.
    expect(echoed.join('')).toBe('line\r\n^C<SIGINT>');
  });

  it('gives the next child of the run the line its exited sibling was still reading for', async () => {
    // Fault class: stale-reader (child exit with demand pending). `node a.js; node b.js`
    // share the terminal; a's read must leave with a, or b's first line goes nowhere.
    const { tty } = terminal();
    const first = foregroundHarness();
    const firstRun = runForegroundChild(first.handle, ctxFor(tty));
    expect(first.guest.poll()).toBe(null);
    first.emitExit(0);
    await firstRun;
    const second = foregroundHarness();
    void runForegroundChild(second.handle, ctxFor(tty));
    tty.write(encoder.encode('yes\r'), () => {});
    expect(decoder.decode(await second.guest.readSync())).toBe('yes\n');
    expect(first.guest.notified()).toBe(0);
  });

  it('restoring raw at exit releases the cooked typing to the next reader, not the exited child', async () => {
    // Fault class: stale-reader. Spawned raw, the child went cooked; its exit restores raw,
    // which releases the pending line (n_tty): the read it left must be gone by then.
    const { tty } = terminal();
    tty.setRaw(true);
    const first = foregroundHarness();
    const firstRun = runForegroundChild(first.handle, ctxFor(tty));
    first.emitTtyMode(false);
    expect(first.guest.poll()).toBe(null);
    tty.write(encoder.encode('abc'), () => {});
    await Promise.resolve();
    first.emitExit(0);
    await firstRun;
    expect(tty.raw).toBe(true);
    expect(decoder.decode((await tty.read()) ?? new Uint8Array())).toBe('abc');
    expect(first.guest.notified()).toBe(0);
  });
});

// Backlog terminal/stdin-read-demand: a child's fd 0 takes bytes from the terminal only when the
// child reads (Node 24.16.0 under a PTY: rifty-npm-pnpm-research/terminal-tty/stdin-pull/node-readings.txt).
describe('foreground child stdin read demand', () => {
  const terminal = () =>
    new TerminalLineDiscipline({ echo: () => {}, signal: () => {}, refuse: () => {} });
  const ctxFor = (tty: TerminalLineDiscipline, stdin: StdinReader = tty) =>
    context(stdin, { terminalInput: tty });
  const text = (bytes: Uint8Array | null) => decoder.decode(bytes ?? new Uint8Array());
  const hex = (bytes: Uint8Array | null) => Buffer.from(bytes ?? new Uint8Array()).toString('hex');
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('keeps a line typed while the child does not read for the next child (typeahead)', async () => {
    const tty = terminal();
    const build = foregroundHarness();
    const buildRun = runForegroundChild(build.handle, ctxFor(tty));
    tty.write(encoder.encode('yes\r'), () => {});
    await flush();
    build.emitExit(0);
    await buildRun;
    const ask = foregroundHarness();
    void runForegroundChild(ask.handle, ctxFor(tty));
    expect(text(await ask.guest.readSync(100))).toBe('yes\n'); // Node: ask got "yes\n"
  });

  it('gives raw keys typed while the child does not read in one read', async () => {
    const tty = terminal();
    const h = foregroundHarness();
    void runForegroundChild(h.handle, ctxFor(tty));
    h.emitTtyMode(true);
    for (const key of ['a', 'b', 'c']) tty.write(encoder.encode(key), () => {});
    await flush();
    expect(h.guest.poll()).toBe(null);
    await flush();
    expect(hex(h.guest.poll())).toBe('616263'); // Node: ["616263"]
  });

  it('a short read takes part of the line and leaves the rest for the next child', async () => {
    const tty = terminal();
    const short = foregroundHarness();
    const shortRun = runForegroundChild(short.handle, ctxFor(tty));
    const read = short.guest.readSync(1);
    tty.write(encoder.encode('abc\r'), () => {});
    expect(hex(await read)).toBe('61'); // Node: short 1 61
    short.emitExit(0);
    await shortRun;
    const ask = foregroundHarness();
    void runForegroundChild(ask.handle, ctxFor(tty));
    expect(text(await ask.guest.readSync(100))).toBe('bc\n'); // Node: ask got "bc\n"
  });

  it('a reader that stops reading leaves the next line in the terminal (reader leaves mid-read)', async () => {
    const tty = terminal();
    const flow = foregroundHarness();
    const flowRun = runForegroundChild(flow.handle, ctxFor(tty));
    expect(flow.guest.poll()).toBe(null);
    tty.write(encoder.encode('one\r'), () => {});
    await flush();
    expect(text(flow.guest.poll())).toBe('one\n');
    expect(flow.guest.poll()).toBe(null);
    flow.guest.unwant(); // pause()
    tty.write(encoder.encode('two\r'), () => {});
    await flush();
    expect(tty.unread).toBe(4);
    flow.emitExit(0);
    await flowRun;
    const ask = foregroundHarness();
    void runForegroundChild(ask.handle, ctxFor(tty));
    expect(text(await ask.guest.readSync(100))).toBe('two\n'); // Node: ask got "two\n"
  });

  it('bytes the terminal released before the reader stopped stay that reader’s, once', async () => {
    const tty = terminal();
    const h = foregroundHarness();
    void runForegroundChild(h.handle, ctxFor(tty));
    expect(h.guest.poll()).toBe(null);
    await flush();
    tty.write(encoder.encode('one\r'), () => {}); // served now, delivered on the next microtask
    h.guest.unwant();
    await flush();
    expect(text(h.guest.poll())).toBe('one\n');
    h.guest.unwant();
    expect(tty.unread).toBe(0);
    await flush();
    expect(h.guest.notified()).toBe(1);
  });

  it('a demand shown before the terminal attaches, or again while a read settles, is served (lost wake-up)', async () => {
    const tty = terminal();
    const h = foregroundHarness();
    expect(h.guest.poll()).toBe(null);
    void runForegroundChild(h.handle, ctxFor(tty));
    tty.write(encoder.encode('a\rb\r'), () => {});
    await flush();
    expect(h.guest.notified()).toBe(1);
    expect(text(h.guest.poll())).toBe('a\n');
    expect(h.guest.poll()).toBe(null);
    await flush();
    expect(h.guest.notified()).toBe(2);
    expect(text(h.guest.poll())).toBe('b\n');
    // pause() then resume() in one tick: the withdrawn read settles after the new demand.
    expect(h.guest.poll()).toBe(null);
    await flush();
    h.guest.unwant();
    expect(h.guest.poll()).toBe(null);
    await flush();
    tty.write(encoder.encode('c\r'), () => {});
    await flush();
    expect(text(h.guest.poll())).toBe('c\n');
  });

  it('a hang-up answers an empty pending read with EOF at once (EOF racing a read)', async () => {
    const tty = terminal();
    const h = foregroundHarness();
    void runForegroundChild(h.handle, ctxFor(tty));
    const pending = h.guest.readSync();
    await flush(); // the terminal read is in flight
    tty.end(() => {});
    expect(await pending).toEqual(new Uint8Array());
    expect(tty.unread).toBe(0);
  });

  it('a hang-up answers a pending read with EOF, and every later read (EOF racing a read)', async () => {
    const tty = terminal();
    const h = foregroundHarness();
    void runForegroundChild(h.handle, ctxFor(tty));
    const pending = h.guest.readSync();
    tty.write(encoder.encode('last\r'), () => {});
    tty.end(() => {});
    expect(text(await pending)).toBe('last\n');
    expect(await h.guest.readSync()).toEqual(new Uint8Array());
    expect(await h.guest.readSync()).toEqual(new Uint8Array());
    const idle = foregroundHarness();
    void runForegroundChild(idle.handle, ctxFor(tty));
    expect(await idle.guest.readSync()).toEqual(new Uint8Array());
  });

  it.each([
    // Node reads 7800 for setRawMode(true) then readSync(0) after `x^D` (n_tty's EOF mark as NUL).
    ['mode, then demand', true, '7800'],
    // Declared until "mode before the next read" (PR 3): the demand can reach the owner before the
    // mode frame; the cooked read then takes `x` and its EOF mark — main's reading.
    ['demand, then mode', false, '78'],
  ])(
    'a read racing a mode switch with `x^D` held loses and duplicates nothing (%s)',
    async (_order, modeFirst, expected) => {
      const tty = terminal();
      const h = foregroundHarness();
      void runForegroundChild(h.handle, ctxFor(tty));
      tty.write(encoder.encode('x\x04'), () => {});
      await flush();
      expect(tty.unread).toBe(2);
      if (modeFirst) h.emitTtyMode(true);
      const read = h.guest.readSync(10);
      if (!modeFirst) h.emitTtyMode(true);
      expect(hex(await read)).toBe(expected);
      expect(tty.unread).toBe(0);
      expect(h.guest.poll()).toBe(null);
      tty.write(encoder.encode('y'), () => {});
      await flush();
      expect(hex(h.guest.poll())).toBe('79');
    },
  );

  it('raw keys left by a paused reader reach the next child as one cooked run', async () => {
    const tty = terminal();
    const raw = foregroundHarness();
    const rawRun = runForegroundChild(raw.handle, ctxFor(tty));
    raw.emitTtyMode(true);
    expect(raw.guest.poll()).toBe(null);
    tty.write(encoder.encode('a'), () => {});
    await flush();
    expect(hex(raw.guest.poll())).toBe('61');
    expect(raw.guest.poll()).toBe(null);
    raw.guest.unwant();
    tty.write(encoder.encode('bc\r'), () => {});
    await flush();
    raw.emitTtyMode(false);
    raw.emitExit(0);
    await rawRun;
    const ask = foregroundHarness();
    void runForegroundChild(ask.handle, ctxFor(tty));
    expect(text(await ask.guest.readSync(100))).toBe('bc\r'); // Node: ask got "bc\r"
  });

  it('a shorter read beside a longer one in flight takes only its length (fs.read(0, 1) while flowing)', async () => {
    const tty = terminal();
    const h = foregroundHarness();
    const run = runForegroundChild(h.handle, ctxFor(tty));
    expect(h.guest.poll()).toBe(null); // the flowing stream
    await flush();
    // fs.read(0) into 1 byte; the stream pauses, but the pending fs.read keeps asking.
    expect(h.guest.poll(1)).toBe(null);
    tty.write(encoder.encode('abc\r'), () => {});
    await flush();
    expect(hex(h.guest.poll(1))).toBe('61');
    expect(tty.unread).toBe(3);
    h.emitExit(0);
    await run;
    const ask = foregroundHarness();
    void runForegroundChild(ask.handle, ctxFor(tty));
    expect(text(await ask.guest.readSync(100))).toBe('bc\n'); // Node (short-read): ask got "bc\n"
  });

  it('a blocking read replaces a standing poll: after it, input waits for the next ask', async () => {
    const tty = terminal();
    const h = foregroundHarness();
    const run = runForegroundChild(h.handle, ctxFor(tty));
    expect(h.guest.poll()).toBe(null); // the flowing stream
    await flush();
    const read = h.guest.readSync(1); // fs.readSync(0) into 1 byte: the guest thread blocks
    tty.write(encoder.encode('abc\r'), () => {});
    expect(hex(await read)).toBe('61');
    await flush();
    expect(tty.unread).toBe(3); // the stream pauses before it reads again
    h.emitExit(0);
    await run;
    const ask = foregroundHarness();
    void runForegroundChild(ask.handle, ctxFor(tty));
    expect(text(await ask.guest.readSync(100))).toBe('bc\n');
  });

  // Node (twice-ctrlD, ctrlD-typed-ahead): `first 0`, then `second 2 7a0a`.
  it.each([
    ['typed while the child reads', false],
    ['typed ahead while the previous child does not read', true],
  ])('a cooked ^D %s answers one read with EOF; the next read goes on', async (_when, ahead) => {
    const tty = terminal();
    if (ahead) {
      const build = foregroundHarness();
      const buildRun = runForegroundChild(build.handle, ctxFor(tty));
      tty.write(encoder.encode('\x04'), () => {});
      await flush();
      build.emitExit(0);
      await buildRun;
    }
    const twice = foregroundHarness();
    void runForegroundChild(twice.handle, ctxFor(tty));
    const first = twice.guest.readSync(100);
    if (!ahead) tty.write(encoder.encode('\x04'), () => {});
    expect(await first).toEqual(new Uint8Array()); // Node: first 0
    const second = twice.guest.readSync(100);
    tty.write(encoder.encode('z\r'), () => {});
    expect(text(await second)).toBe('z\n'); // Node: second 2 7a0a
    expect(tty.unread).toBe(0);
  });

  it('a hang-up after a ^D record ends every later read (the real end latches)', async () => {
    const tty = terminal();
    const h = foregroundHarness();
    void runForegroundChild(h.handle, ctxFor(tty));
    tty.write(encoder.encode('\x04'), () => {});
    expect(await h.guest.readSync()).toEqual(new Uint8Array());
    tty.end(() => {});
    expect(await h.guest.readSync()).toEqual(new Uint8Array());
    expect(await h.guest.readSync()).toEqual(new Uint8Array());
    tty.write(encoder.encode('z\r'), () => {}); // refused after the hang-up
    expect(await h.guest.readSync()).toEqual(new Uint8Array());
  });

  it('a hang-up racing a ^D record answers the read once each, never hangs', async () => {
    const tty = terminal();
    const h = foregroundHarness();
    void runForegroundChild(h.handle, ctxFor(tty));
    const pending = h.guest.readSync();
    await flush(); // the terminal read is in flight
    tty.write(encoder.encode('\x04'), () => {});
    tty.end(() => {});
    expect(await pending).toEqual(new Uint8Array());
    expect(await h.guest.readSync()).toEqual(new Uint8Array());
    expect(tty.unread).toBe(0);
  });

  it('a ^D record released to a stream that then pauses stays for its next read, once', async () => {
    const tty = terminal();
    const h = foregroundHarness();
    void runForegroundChild(h.handle, ctxFor(tty));
    expect(h.guest.poll()).toBe(null); // flowing: the demand stands
    tty.write(encoder.encode('\x04'), () => {});
    await flush(); // the record left the terminal for this child
    tty.write(encoder.encode('z\r'), () => {});
    await flush();
    expect(tty.unread).toBe(2); // nothing more moves before the record is read
    h.guest.unwant(); // paused before reading it
    expect(h.guest.poll()).toEqual(new Uint8Array()); // resumed: the record, once
    expect(h.guest.poll()).toBe(null);
    await flush();
    expect(text(h.guest.poll())).toBe('z\n');
  });

  it('a spawnSync child that leaves in the middle of a read takes nothing more', async () => {
    const tty = terminal();
    const h = foregroundHarness();
    const run = runForegroundChild(h.handle, ctxFor(tty));
    const release = h.input.lend();
    const reading = expect(h.guest.readSync(100)).rejects.toMatchObject({ code: 'EBADF' });
    await flush();
    release(); // the child exits; its parent does not read
    await reading;
    await flush();
    tty.write(encoder.encode('yes\r'), () => {});
    await flush();
    expect(tty.unread).toBe(4);
    h.emitExit(0);
    await run;
    const ask = foregroundHarness();
    void runForegroundChild(ask.handle, ctxFor(tty));
    expect(text(await ask.guest.readSync(100))).toBe('yes\n'); // Node (spawnSync-child-noread)
  });

  it('a blocked spawnSync parent asks for nothing; its child reads, then the parent asks again', async () => {
    const tty = terminal();
    const h = foregroundHarness();
    void runForegroundChild(h.handle, ctxFor(tty));
    expect(h.guest.poll()).toBe(null);
    const release = h.input.lend();
    const waiting = h.guest.notified();
    tty.write(encoder.encode('one\r'), () => {});
    await flush();
    expect(tty.unread).toBe(4);
    expect(text(await h.guest.readSync(100))).toBe('one\n');
    expect(h.guest.notified()).toBe(waiting);
    tty.write(encoder.encode('two\r'), () => {});
    await flush();
    expect(tty.unread).toBe(4);
    const before = h.guest.notified();
    release();
    expect(h.guest.notified()).toBe(before + 1);
    expect(h.guest.poll()).toBe(null);
    await flush();
    expect(text(h.guest.poll())).toBe('two\n');
  });

  it('property: one terminal read in flight; terminal input falls only by what the child takes', async () => {
    for (let seed = 1; seed <= 40; seed++) {
      let state = seed;
      const next = (n: number): number => {
        state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
        return (state >>> 8) % n;
      };
      const tty = terminal();
      let inFlight = 0;
      const faults: string[] = [];
      // `asked`: the longest read the child has outstanding; `taken`/`got`: bytes the terminal
      // released / the child received, since this child started.
      let model = { wanting: false, syncPending: false, asked: 0, taken: 0, got: 0 };
      // The terminal's slots as n_tty counts them (no ^D here): typed, less what reads took.
      // `line`: the cooked line still editable; a mode switch releases it.
      let slots = 0;
      let line = 0;
      const source: StdinReader = {
        read(signal, length = 65_536) {
          if (!signal) throw new Error('a source read with no withdrawal signal');
          if (!model.wanting && !model.syncPending)
            faults.push(`seed ${seed}: read with no demand`);
          if (length > model.asked) faults.push(`seed ${seed}: asked ${length} > ${model.asked}`);
          if (++inFlight > 1) faults.push(`seed ${seed}: ${inFlight} reads in flight`);
          // In flight until it settles or is withdrawn (the discipline drops it at once).
          let live = true;
          const leave = (): void => {
            if (live) inFlight--;
            live = false;
          };
          signal.addEventListener('abort', leave, { once: true });
          const own = model;
          return tty.read(signal, length).then((bytes) => {
            leave();
            // Released before a withdrawal reached it: the child's (a Node stream's buffer).
            if (bytes && !own.wanting && !own.syncPending && !signal.aborted)
              faults.push(`seed ${seed}: bytes moved with no demand`);
            if (bytes) {
              own.taken += bytes.length;
              slots -= bytes.length;
            }
            return bytes;
          });
        },
      };
      let child = foregroundHarness();
      // Every byte that left the terminal is still readable by the child.
      const drain = (): void => {
        const held = model.taken - model.got;
        const rest = held > 0 ? (child.guest.poll(held)?.length ?? 0) : 0;
        if (rest !== held) faults.push(`seed ${seed}: ${held} held, ${rest} readable`);
        model.got += rest;
      };
      void runForegroundChild(child.handle, ctxFor(tty, source));
      for (let step = 0; step < 60; step++) {
        const op = next(8);
        if (op <= 1) {
          const keys = tty.raw ? ['a', 'bc', 'z'] : ['a', 'bc', '\r', 'x\r', '\x7f'];
          const key = keys[next(keys.length)] as string;
          for (const char of key) {
            if (tty.raw) slots++;
            else if (char === '\x7f') {
              if (line > 0) [line, slots] = [line - 1, slots - 1];
            } else if (char === '\r') [line, slots] = [0, slots + 1];
            else [line, slots] = [line + 1, slots + 1];
          }
          tty.write(encoder.encode(key), () => {});
        } else if (op === 2) {
          const length = 1 + next(4);
          model.wanting = true; // an empty poll asks before it returns
          model.asked = Math.max(model.asked, length);
          const bytes = child.guest.poll(length);
          model.wanting = bytes === null;
          if (bytes) model.got += bytes.length;
          if (!model.wanting && !model.syncPending) model.asked = 0;
        } else if (op === 3) {
          model.wanting = false;
          if (!model.syncPending) model.asked = 0;
          child.guest.unwant();
        } else if (op === 4 && !model.syncPending) {
          const length = 1 + next(4);
          model.syncPending = true;
          model.wanting = false; // the blocked guest's stream asks again only when woken
          model.asked = length;
          const own = model;
          void child.guest.readSync(length).then(
            (bytes) => {
              own.got += bytes.length;
              own.syncPending = false; // a poll's demand made since then stands
              if (!own.wanting) own.asked = 0;
            },
            () => {
              own.syncPending = false;
            },
          );
        } else if (op === 5) {
          child.emitTtyMode(!tty.raw);
          line = 0;
        } else if (op === 6) {
          await flush(); // a settled readSync's bytes reach the child first
          drain();
          child.emitExit(0);
          model = { wanting: false, syncPending: false, asked: 0, taken: 0, got: 0 };
          child = foregroundHarness();
          void runForegroundChild(child.handle, ctxFor(tty, source));
        }
        if (next(3) === 0) continue; // the next step lands in the same tick: races a settle
        await flush();
        if (!model.wanting && !model.syncPending && inFlight > 0)
          faults.push(`seed ${seed}: a read stayed in flight with no demand`);
        // What left the terminal sits in the child's pipe at most one read's worth.
        const held = model.taken - model.got;
        if (held < 0 || held > 4) faults.push(`seed ${seed}: ${held} bytes held in the pipe`);
        if (tty.unread !== slots) faults.push(`seed ${seed}: ${tty.unread} unread, ${slots} typed`);
      }
      await flush();
      drain();
      // What the terminal still counts, it still gives: raw, one read takes it all.
      child.emitExit(0);
      if (!tty.raw) tty.setRaw(true);
      const rest = tty.unread;
      const left = rest > 0 ? ((await tty.read(undefined, 65_536))?.length ?? 0) : 0;
      if (left !== rest || rest !== slots)
        faults.push(`seed ${seed}: ${rest} unread, ${slots} typed, ${left} read`);
      expect(faults).toEqual([]);
    }
  });
});

// Live Node 24.16.0 under interactive bash on a PTY: a program's own end decides the line,
// its death by SIGINT ends it with 130.
describe('foreground child signals', () => {
  function line(text: string, h = foregroundHarness()) {
    const controller = new AbortController();
    const foreground = new ForegroundPrograms(() => controller.abort());
    const shell = new Shell();
    const child: ShellCommand = (_args, ctx) => runForegroundChild(h.handle, ctx);
    shell.registerCommand('child', child);
    // `npm install` whose package's script is the program.
    shell.registerCommand('install', async (_args, ctx) => {
      const script = new Shell();
      script.registerCommand('child', child);
      const exit = await runCapturedShellCommand(script, 'child', { ...ctx });
      ctx.stdout.write(`${exit.code} ${exit.signal} ${exit.stdout}`);
      return 1;
    });
    const output: string[] = [];
    const run = shell.run(text, {
      signal: controller.signal,
      foreground,
      onChunk: (chunk) => output.push(chunk),
    });
    return { h, foreground, controller, run, output };
  }
  /** A program with a listener: the signal arrives and nothing ends. */
  function listening() {
    const h = foregroundHarness();
    h.handle.signalTree.mockImplementation(() => true);
    return h;
  }
  const joined = (h: ReturnType<typeof foregroundHarness>) =>
    vi.waitFor(() => expect(h.attachedExit()).toBe(true));

  it('hands every Ctrl-C to the program, whose own end decides the line', async () => {
    const { h, foreground, run, output } = line('child && echo NEXT', listening());
    await joined(h);
    foreground.send('SIGINT');
    foreground.send('SIGINT');
    expect(h.handle.signalTree.mock.calls).toEqual([['SIGINT'], ['SIGINT']]);
    h.emitStdout('bye\n');
    h.emitExit(0);
    expect(await run).toMatchObject({ exitCode: 0 });
    expect(output.join('')).toBe('bye\nNEXT\n');
    expect(h.kill).not.toHaveBeenCalled();
  });

  it('a program that dies of SIGINT takes the rest of its line, status 130', async () => {
    const { h, foreground, run, output } = line('child; echo NEXT', listening());
    await joined(h);
    foreground.send('SIGINT');
    h.emitExit(null, 'SIGINT');
    expect(await run).toMatchObject({ exitCode: 130 });
    expect(output.join('')).toBe('');
  });

  it('one that dies of SIGQUIT leaves the line going, as bash', async () => {
    const { h, foreground, run, output } = line('child; echo $?', listening());
    await joined(h);
    foreground.send('SIGQUIT');
    h.emitExit(null, 'SIGQUIT');
    expect(await run).toMatchObject({ exitCode: 0 });
    expect(output.join('')).toBe('131\n');
  });

  it('a script that catches the key ends of it; npm and its line go on', async () => {
    const { h, foreground, run, output } = line('install; echo $?', listening());
    await joined(h);
    foreground.send('SIGINT');
    h.emitStdout('bye\n');
    h.emitExit(0);
    expect(await run).toMatchObject({ exitCode: 0 });
    expect(output.join('')).toBe('null SIGINT bye\n1\n');
  });

  const stop = (l: ReturnType<typeof line>) => l.controller.abort();
  const hangUp = (l: ReturnType<typeof line>) => l.foreground.hangUp();
  it.each([
    ['stop', 'SIGTERM', 'child', stop],
    ['hang-up', 'SIGHUP', 'child', hangUp],
    ['stop', 'SIGTERM', 'install', stop],
    ['hang-up', 'SIGHUP', 'install', hangUp],
  ] as const)('a %s is %s to `%s`, and the hard end only after the grace', async (...row) => {
    const [, signal, text, end] = row;
    const started = line(text, listening());
    const { h, run } = started;
    await joined(h);
    vi.useFakeTimers();
    try {
      end(started);
      expect(h.handle.signalTree.mock.calls).toEqual([[signal]]);
      vi.advanceTimersByTime(STOP_GRACE_MS - 1);
      expect(h.kill).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(h.kill.mock.calls).toEqual([['SIGKILL']]);
    } finally {
      vi.useRealTimers();
    }
    h.emitExit(null, 'SIGKILL');
    expect(await run).toMatchObject({ exitCode: 130 });
  });

  it('a stop after the SIGTERM of `timeout` takes the usual grace', async () => {
    const started = line('timeout 0.05 child', listening());
    const { h, run } = started;
    await vi.waitFor(() =>
      expect(h.handle.signalTree.mock.calls).toEqual([['SIGTERM'], ['SIGCONT']]),
    );
    vi.useFakeTimers();
    try {
      stop(started);
      vi.advanceTimersByTime(STOP_GRACE_MS - 1);
      expect(h.kill).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(h.kill.mock.calls).toEqual([['SIGKILL']]);
    } finally {
      vi.useRealTimers();
    }
    h.emitExit(null, 'SIGKILL');
    expect(await run).toMatchObject({ exitCode: 130 });
  });

  it('a program that ends within the grace is never killed', async () => {
    const { h, controller, run } = line('child', listening());
    await joined(h);
    vi.useFakeTimers();
    try {
      controller.abort();
      h.emitExit(0);
      vi.advanceTimersByTime(STOP_GRACE_MS * 2);
      expect(h.kill).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
    await run;
  });

  it('with no program in the foreground Ctrl-C ends the line', async () => {
    const ended = vi.fn();
    const foreground = new ForegroundPrograms(ended);
    const leave = foreground.join(() => {});
    foreground.send('SIGINT');
    leave(null);
    expect(ended).not.toHaveBeenCalled();
    foreground.send('SIGINT');
    expect(ended).toHaveBeenCalledOnce();
  });
});
