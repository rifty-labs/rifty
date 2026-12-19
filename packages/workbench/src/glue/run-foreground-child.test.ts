import { type CommandContext, Shell, TerminalLineDiscipline } from '@riftydev/shell';
import { describe, expect, it, vi } from 'vitest';
import { runForegroundChild } from './run-foreground-child.ts';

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
    readonly write?: Error;
    readonly end?: Error;
    readonly deferWrites?: boolean;
    readonly kill?: Error | false;
    readonly exitOnKill?: readonly [code: number | null, signal: string | null];
  } = {},
) {
  const listeners = new Map<string, Array<(value?: unknown) => void>>();
  const stdoutListeners: Array<(chunk: unknown) => void> = [];
  const stderrListeners: Array<(chunk: unknown) => void> = [];
  const stdinListeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const ttyModeListeners: Array<(raw: boolean | 'start' | 'reset', pid?: number) => void> = [];
  const writes: Uint8Array[] = [];
  let ended = 0;
  const emitExit = (code: number | null, signal: string | null = null): void => {
    for (const listener of listeners.get('exit') ?? []) {
      (listener as (...args: unknown[]) => void)(code, signal);
    }
  };
  const kill = vi.fn((_signal?: string) => {
    if (faults.exitOnKill) emitExit(...faults.exitOnKill);
    if (faults.kill instanceof Error) throw faults.kill;
    return faults.kill ?? true;
  });
  const resize = vi.fn((_cols: number, _rows: number) => true);
  const writeCallbacks: Array<(error?: Error | null) => void> = [];
  const writer = {
    get writable() {
      return ended === 0;
    },
    write(chunk: unknown, callback?: (error?: Error | null) => void) {
      if (!(chunk instanceof Uint8Array)) throw new Error('expected byte stdin chunk');
      writes.push(chunk.slice());
      if (callback) {
        if (faults.deferWrites) writeCallbacks.push(callback);
        else callback(faults.write);
      }
      return true;
    },
    end() {
      ended += 1;
      queueMicrotask(() => {
        const event = faults.end ? 'error' : 'finish';
        for (const listener of stdinListeners.get(event) ?? []) listener(faults.end);
      });
      return writer;
    },
    once(event: string, listener: (...args: unknown[]) => void) {
      const wrapped = (...args: unknown[]): void => {
        writer.removeListener(event, wrapped);
        listener(...args);
      };
      const current = stdinListeners.get(event) ?? [];
      current.push(wrapped);
      stdinListeners.set(event, current);
      return writer;
    },
    removeListener(event: string, listener: (...args: unknown[]) => void) {
      const current = stdinListeners.get(event);
      if (current) {
        stdinListeners.set(
          event,
          current.filter((candidate) => candidate !== listener),
        );
      }
      return writer;
    },
  };
  const stdin = vi.fn(() => {
    if (faults.stdin) throw faults.stdin;
    return writer;
  });
  const handle = {
    stdout: () => ({
      on: (_event: 'data', listener: (chunk: unknown) => void) => stdoutListeners.push(listener),
    }),
    stderr: () => ({
      on: (_event: 'data', listener: (chunk: unknown) => void) => stderrListeners.push(listener),
    }),
    stdin,
    on(event: 'exit' | 'message', listener: (value?: unknown) => void) {
      const current = listeners.get(event) ?? [];
      current.push(listener);
      listeners.set(event, current);
    },
    resize,
    onTtyMode(listener: (raw: boolean | 'start' | 'reset', pid?: number) => void) {
      ttyModeListeners.push(listener);
    },
    completeWrite(error?: Error) {
      writeCallbacks.shift()?.(error);
    },
    kill,
  };
  return {
    handle,
    writes,
    stdin,
    kill,
    resize,
    completeWrite: handle.completeWrite,
    ended: () => ended,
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

  it('forwards source chunks in order and ends child stdin at source EOF', async () => {
    const h = foregroundHarness();
    const chunks: Array<Uint8Array | null> = [encoder.encode('one'), encoder.encode('two'), null];
    const run = runForegroundChild(h.handle, context({ read: async () => chunks.shift() ?? null }));

    try {
      await vi.waitFor(() => {
        expect(h.writes.map((chunk) => decoder.decode(chunk))).toEqual(['one', 'two']);
        expect(h.ended()).toBe(1);
      });
    } finally {
      h.emitExit(0);
      await run;
    }
  });

  it('keeps one stdin write in flight before reading the next source chunk', async () => {
    const h = foregroundHarness({ deferWrites: true });
    const chunks: Array<Uint8Array | null> = [encoder.encode('one'), encoder.encode('two'), null];
    const read = vi.fn(async () => chunks.shift() ?? null);
    const run = runForegroundChild(h.handle, context({ read }));

    try {
      await vi.waitFor(() => expect(h.writes).toHaveLength(1));
      expect(read).toHaveBeenCalledOnce();

      h.completeWrite();
      await vi.waitFor(() => expect(h.writes).toHaveLength(2));
      expect(read).toHaveBeenCalledTimes(2);

      h.completeWrite();
      await vi.waitFor(() => expect(h.ended()).toBe(1));
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      h.emitExit(0);
      await run;
    }
  });

  it('drops a pending source read when the child exits', async () => {
    const h = foregroundHarness();
    const pending = deferred<Uint8Array | null>();
    const read = vi.fn(() => pending.promise);
    const run = runForegroundChild(h.handle, context({ read }));

    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    h.emitExit(0);
    await expect(run).resolves.toEqual({ code: 0, signal: null });

    pending.resolve(encoder.encode('late'));
    await Promise.resolve();
    await Promise.resolve();
    expect(h.writes).toEqual([]);
    expect(h.ended()).toBe(0);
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
    expect(h.stdin).not.toHaveBeenCalled();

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
    await vi.waitFor(() => expect(h.kill).toHaveBeenCalledWith('SIGTERM'));
    expect(await settledOr(outcome, 'pending')).toBe('pending');
    expect(onExit).not.toHaveBeenCalled();
    expect(unsubscribe).not.toHaveBeenCalled();

    h.emitExit(1);
    await expect(run).rejects.toThrow('stdin source failed');
    expect(onExit).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it.each([
    ['write', { write: new Error('child stdin write failed') }],
    ['end', { end: new Error('child stdin end failed') }],
  ] as const)(
    'rejects and runs kill/exit cleanup once when stdin %s fails',
    async (_phase, faults) => {
      const fault: { readonly write?: Error; readonly end?: Error } = faults;
      const h = foregroundHarness(fault);
      const onExit = vi.fn();
      const chunks: Array<Uint8Array | null> =
        fault.write === undefined ? [null] : [encoder.encode('input'), null];
      const run = runForegroundChild(
        h.handle,
        context({ read: async () => chunks.shift() ?? null }),
        { onExit },
      );

      const outcome = run.then(
        () => 'resolved' as const,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      await vi.waitFor(() => expect(h.kill).toHaveBeenCalledWith('SIGTERM'));
      expect(await settledOr(outcome, 'pending')).toBe('pending');
      expect(onExit).not.toHaveBeenCalled();

      h.emitExit(1);
      await expect(run).rejects.toThrow(fault.write?.message ?? fault.end?.message);
      expect(onExit).toHaveBeenCalledOnce();
    },
  );
});

describe('foreground child terminal mode (ADR-0619)', () => {
  const terminal = () => {
    const echoed: string[] = [];
    const tty = new TerminalLineDiscipline({
      echo: (text) => echoed.push(text),
      interrupt: () => echoed.push('<SIGINT>'),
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
    await vi.waitFor(() => expect(h.writes.map((chunk) => [...chunk])).toEqual([[3]]));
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
    await vi.waitFor(() => expect(h.writes.map((chunk) => [...chunk])).toEqual([[120]]));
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

  it('cooked ^C interrupts even while a child stdin write is still pending', async () => {
    const h = foregroundHarness({ deferWrites: true });
    const { tty, echoed } = terminal();
    void runForegroundChild(h.handle, ctxFor(tty)).catch(() => {});
    tty.write(encoder.encode('line\r'), () => {});
    await vi.waitFor(() =>
      expect(h.writes.map((chunk) => decoder.decode(chunk))).toEqual(['line\n']),
    );
    tty.write(encoder.encode('more\x03'), () => {});
    // n_tty's isig drops the write's unflushed echo: Node under a PTY shows only `^C`.
    expect(echoed.join('')).toBe('line\r\n^C<SIGINT>');
  });

  it('gives the next child of the run the line its exited sibling never read', async () => {
    // Fault class: stale-reader. `node a.js; node b.js` share the terminal; a's
    // pump read must leave with a, or b's first line goes nowhere.
    const { tty } = terminal();
    const first = foregroundHarness();
    const firstRun = runForegroundChild(first.handle, ctxFor(tty));
    await Promise.resolve();
    first.emitExit(0);
    await firstRun;
    const second = foregroundHarness();
    void runForegroundChild(second.handle, ctxFor(tty));
    tty.write(encoder.encode('yes\r'), () => {});
    await vi.waitFor(() =>
      expect(second.writes.map((chunk) => decoder.decode(chunk))).toEqual(['yes\n']),
    );
    expect(first.writes).toEqual([]);
  });

  it('restoring raw at exit releases the cooked typing to the next reader, not the exited child', async () => {
    // Fault class: stale-reader. Spawned raw, the child went cooked; its exit restores raw,
    // which releases the pending line (n_tty): the read it left must be gone by then.
    const { tty } = terminal();
    tty.setRaw(true);
    const first = foregroundHarness();
    const firstRun = runForegroundChild(first.handle, ctxFor(tty));
    first.emitTtyMode(false);
    tty.write(encoder.encode('abc'), () => {});
    await Promise.resolve();
    first.emitExit(0);
    await firstRun;
    expect(tty.raw).toBe(true);
    expect(decoder.decode((await tty.read()) ?? new Uint8Array())).toBe('abc');
    expect(first.writes).toEqual([]);
  });
});
