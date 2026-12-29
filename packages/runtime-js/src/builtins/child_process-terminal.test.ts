import {
  ProcessManager,
  type TtyMode,
  type WorkerInitMessage,
  type WorkerProcessHandle,
  setKernelWorkerUrl,
} from '@riftydev/kernel';
/**
 * The terminal relay one parent runs for its child (ADR-0619): own frames tagged with the
 * child's pid, descendants' passed as tagged, the reset Node's exit performs, nothing after
 * the child's end. Node v24.16.0 under a PTY (terminal-tty/inherit): `node-child-reset-start.txt`
 * (the exit restores the mode from the child's start, through any TTY fd, changed or not),
 * `node-child-raw-signal-restore.txt` (SIGINT/SIGTERM reset, SIGKILL/HUP/QUIT none). The
 * handle is the kernel's own over a real ProcessManager; only the browser's `Worker` is
 * absent in Node and stands in. Real Workers: `tests/browser-unit/terminal-tty-inherit.spec.ts`.
 */
import { NotImplementedError } from '@riftydev/vfs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ChildTerminal,
  bindChildTerminal,
  hostTerminalStdio,
} from './child_process-terminal.ts';

const BOOTSTRAP = { stdinIsTTY: true, stdoutIsTTY: true, stderrIsTTY: true, cols: 80, rows: 24 };

type Listener = (event: MessageEvent) => void;
/** The browser's `Worker`, absent in Node: records the kernel's init, delivers its exit. */
class BoundaryWorker {
  static last: BoundaryWorker | undefined;
  readonly posted: unknown[] = [];
  readonly #listeners = new Map<string, Set<Listener>>();
  constructor() {
    BoundaryWorker.last = this;
  }
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  terminate(): void {}
  addEventListener(type: string, listener: Listener): void {
    const set = this.#listeners.get(type) ?? new Set();
    set.add(listener);
    this.#listeners.set(type, set);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.#listeners.get(type)?.delete(listener);
  }
  fire(type: string, event: MessageEvent): void {
    for (const listener of [...(this.#listeners.get(type) ?? [])]) listener(event);
  }
}

interface OutputStdio {
  sealWorkerOutput(state: WorkerInitMessage['spec']['outputState']): boolean;
  workerOutputAttestation(state: WorkerInitMessage['spec']['outputState']): string;
}

beforeEach(() => {
  vi.stubGlobal('Worker', BoundaryWorker);
  setKernelWorkerUrl('https://example.invalid/kernel-worker.js');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A kernel Worker child, driven from its realm's side of the channel. */
async function workerChild() {
  const handle = new ProcessManager().spawnWorker('node', {
    entry: { kind: 'source', code: 'void 0;', sourceUrl: '/tmp/x.js' },
    argv: ['rifty', '/tmp/x.js'],
    env: {},
    cwd: '/workspace',
  }) as WorkerProcessHandle;
  const worker = BoundaryWorker.last as BoundaryWorker;
  const init = worker.posted[0] as WorkerInitMessage;
  const stdio = await vi.importActual<OutputStdio>('../../../kernel/src/worker-stdio-drain.ts');
  const ipc = init.spec.stdio.ipc;
  const resized: [number, number][] = [];
  ipc.addEventListener('message', (event: MessageEvent) => {
    const frame = event.data as { kind?: string; cols?: number; rows?: number };
    if (frame.kind === 'ipc:tty-resize') resized.push([frame.cols ?? 0, frame.rows ?? 0]);
  });
  ipc.start();
  const ended = new Promise<void>((resolve) => {
    handle.on('close', () => resolve());
  });
  return {
    handle,
    resized,
    frame(raw: TtyMode, pid?: number) {
      ipc.postMessage({ kind: 'control:tty-mode', raw, ...(pid === undefined ? {} : { pid }) });
    },
    async exit(code: number) {
      stdio.sealWorkerOutput(init.spec.outputState);
      const attestation = stdio.workerOutputAttestation(init.spec.outputState);
      worker.fire(
        'message',
        new MessageEvent('message', { data: { type: 'exit', code, attestation } }),
      );
      await ended;
    },
    async kill(signal: string) {
      stdio.sealWorkerOutput(init.spec.outputState);
      handle.kill(signal);
      await ended;
    },
    async peerDeath() {
      stdio.sealWorkerOutput(init.spec.outputState);
      ipc.postMessage({ kind: 'control:peer-closing' });
      await ended;
    },
  };
}

/** The parent's terminal: the frames it posts up, the resizes it delivers. */
function parentTerminal() {
  const posted: [TtyMode, number | undefined][] = [];
  const resizeListeners = new Set<(cols: number, rows: number) => void>();
  const terminal: ChildTerminal = {
    bootstrap: BOOTSTRAP,
    post: (raw, pid) => posted.push([raw, pid]),
    onResize(listener) {
      resizeListeners.add(listener);
      return () => void resizeListeners.delete(listener);
    },
  };
  return {
    terminal,
    posted,
    resize(cols: number, rows: number) {
      for (const listener of resizeListeners) listener(cols, rows);
    },
    listening: () => resizeListeners.size,
  };
}

describe('bindChildTerminal', () => {
  it("tags the child's own frames with its pid and passes a descendant's as tagged", async () => {
    const child = await workerChild();
    const parent = parentTerminal();
    const pid = child.handle.pid;
    bindChildTerminal(child.handle, parent.terminal);
    child.frame('start');
    child.frame(true);
    child.frame('start', 9);
    child.frame(true, 9);
    child.frame('reset', 9);
    child.frame(false);
    await vi.waitFor(() =>
      expect(parent.posted).toEqual([
        ['start', pid],
        [true, pid],
        ['start', 9],
        [true, 9],
        ['reset', 9],
        [false, pid],
      ]),
    );
    await child.exit(0);
  });

  it.each([0, 1])('resets a child that started on the terminal at exit code %s', async (code) => {
    const child = await workerChild();
    const parent = parentTerminal();
    bindChildTerminal(child.handle, parent.terminal);
    child.frame('start');
    await vi.waitFor(() => expect(parent.posted).toHaveLength(1));
    await child.exit(code);
    expect(parent.posted).toEqual([
      ['start', child.handle.pid],
      ['reset', child.handle.pid],
    ]);
  });

  it.each(['SIGINT', 'SIGTERM'])(
    'resets a child that started on the terminal at %s',
    async (signal) => {
      const child = await workerChild();
      const parent = parentTerminal();
      bindChildTerminal(child.handle, parent.terminal);
      child.frame('start');
      await vi.waitFor(() => expect(parent.posted).toHaveLength(1));
      await child.kill(signal);
      expect(child.handle.signalCode).toBe(signal);
      expect(parent.posted).toEqual([
        ['start', child.handle.pid],
        ['reset', child.handle.pid],
      ]);
    },
  );

  it.each(['SIGKILL', 'SIGHUP', 'SIGQUIT'])(
    'sends no reset when the child dies by %s',
    async (signal) => {
      const child = await workerChild();
      const parent = parentTerminal();
      bindChildTerminal(child.handle, parent.terminal);
      child.frame('start');
      child.frame(true);
      await vi.waitFor(() => expect(parent.posted).toHaveLength(2));
      await child.kill(signal);
      expect(parent.posted).toEqual([
        ['start', child.handle.pid],
        [true, child.handle.pid],
      ]);
    },
  );

  it('sends no reset for a child that never started on the terminal', async () => {
    const child = await workerChild();
    const parent = parentTerminal();
    bindChildTerminal(child.handle, parent.terminal);
    child.frame('start', 9);
    await vi.waitFor(() => expect(parent.posted).toHaveLength(1));
    await child.exit(0);
    expect(parent.posted).toEqual([['start', 9]]);
  });

  it('on peer death sends no reset and stops relaying and resizing', async () => {
    const child = await workerChild();
    const parent = parentTerminal();
    bindChildTerminal(child.handle, parent.terminal);
    child.frame('start');
    await vi.waitFor(() => expect(parent.posted).toHaveLength(1));
    await child.peerDeath();
    // The kernel still delivers a late frame; the relay, bound first, has let go.
    const seen: unknown[] = [];
    child.handle.onTtyMode((mode) => seen.push(mode));
    child.frame(true);
    parent.resize(100, 24);
    await vi.waitFor(() => expect(seen).toEqual([true]), { timeout: 300 });
    expect(parent.posted).toEqual([['start', child.handle.pid]]);
    expect(child.resized).toEqual([]);
    expect(parent.listening()).toBe(0);
  });

  it('forwards resizes until the exit, and none after it', async () => {
    const child = await workerChild();
    const parent = parentTerminal();
    bindChildTerminal(child.handle, parent.terminal);
    parent.resize(100, 24);
    await vi.waitFor(() => expect(child.resized).toEqual([[100, 24]]));
    await child.exit(0);
    expect(parent.listening()).toBe(0);
    parent.resize(120, 30);
    expect(child.resized).toEqual([[100, 24]]);
  });

  it('a child under a parent with no mode channel gets resizes only', async () => {
    const child = await workerChild();
    const parent = parentTerminal();
    bindChildTerminal(child.handle, { bootstrap: BOOTSTRAP, onResize: parent.terminal.onResize });
    child.frame('start');
    parent.resize(90, 20);
    await vi.waitFor(() => expect(child.resized).toEqual([[90, 20]]));
    await child.exit(0);
    expect(parent.posted).toEqual([]);
  });
});

describe('a host program on the terminal (sh)', () => {
  it('posts a mode change once, with its own pid, as libuv changes a mode once', () => {
    const parent = parentTerminal();
    const host = hostTerminalStdio(parent.terminal, () => 5);
    host.stdio.terminalInput?.setRaw(false);
    host.stdio.terminalInput?.setRaw(true);
    host.stdio.terminalInput?.setRaw(true);
    expect(host.stdio.terminalInput?.raw).toBe(true);
    expect(parent.posted).toEqual([[true, 5]]);
  });

  it("hands a stage on its terminal the parent's mode channel and live size, until it closes", () => {
    const parent = parentTerminal();
    const host = hostTerminalStdio(parent.terminal, () => 5);
    const child = host.childTerminal(host.stdio);
    expect(child?.bootstrap).toEqual(BOOTSTRAP);
    child?.post?.(true, 9);
    expect(parent.posted).toEqual([[true, 9]]);
    const sizes: [number, number][] = [];
    const stop = child?.onResize?.((cols, rows) => sizes.push([cols, rows]));
    parent.resize(100, 30);
    expect(host.childTerminal(host.stdio)?.bootstrap).toMatchObject({ cols: 100, rows: 30 });
    stop?.();
    host.close();
    parent.resize(120, 40);
    expect(sizes).toEqual([[100, 30]]);
    expect(parent.listening()).toBe(0);
  });

  // Node 24.16.0 under a PTY (oracle-rows-r1.txt, rows sh-pipe / sh-out-pipe / sh-err-pipe):
  // a stage's fd 2 is where sh left it whatever its fd 1 is, and the reverse.
  it('gives a stage the fd 2 sh gives it, whatever its fd 1 is', () => {
    const parent = parentTerminal();
    const host = hostTerminalStdio(parent.terminal, () => 5);
    const { terminal, ...input } = host.stdio;
    const piped = host.childTerminal(input);
    expect(piped?.bootstrap).toEqual({ ...BOOTSTRAP, stdoutIsTTY: false });
    expect(piped?.post).toBe(parent.terminal.post);
    const outPiped = hostTerminalStdio(
      { ...parent.terminal, bootstrap: { ...BOOTSTRAP, stdoutIsTTY: false } },
      () => 5,
    );
    expect(outPiped.stdio.terminal).toBeUndefined();
    expect(outPiped.childTerminal(outPiped.stdio)?.bootstrap).toEqual({
      ...BOOTSTRAP,
      stdoutIsTTY: false,
    });
    const errPiped = hostTerminalStdio(
      { ...parent.terminal, bootstrap: { ...BOOTSTRAP, stderrIsTTY: false } },
      () => 5,
    );
    expect(errPiped.childTerminal(errPiped.stdio)?.bootstrap).toEqual({
      ...BOOTSTRAP,
      stderrIsTTY: false,
    });
    // `2> file` in the line.
    expect(host.childTerminal({ ...host.stdio, stderrIsTTY: false })?.bootstrap).toEqual({
      ...BOOTSTRAP,
      stderrIsTTY: false,
    });
  });

  it('gives a stage with only an output fd on the terminal the mode channel for its reset', () => {
    const parent = parentTerminal();
    const host = hostTerminalStdio(parent.terminal, () => 5);
    const child = host.childTerminal({ terminal: host.stdio.terminal });
    expect(child?.bootstrap).toEqual({
      ...BOOTSTRAP,
      stdinIsTTY: false,
      stderrIsTTY: false,
    });
    expect(child?.post).toBe(parent.terminal.post);
  });

  it('tells a stage whose fd 0 alone is the terminal of its resizes', () => {
    const parent = parentTerminal();
    const host = hostTerminalStdio(parent.terminal, () => 5);
    const { terminalInput } = host.stdio;
    const sizes: [number, number][] = [];
    host.childTerminal({ terminalInput })?.onResize?.((cols, rows) => sizes.push([cols, rows]));
    parent.resize(100, 30);
    expect(sizes).toEqual([[100, 30]]);
  });

  it('gives a stage with no fd on the terminal none', () => {
    const host = hostTerminalStdio(parentTerminal().terminal, () => 5);
    expect(host.childTerminal({})).toBeUndefined();
  });

  it("refuses raw mode on a spawnSync child's terminal and passes the refusal on", () => {
    const parent = parentTerminal();
    const host = hostTerminalStdio(
      { bootstrap: { ...BOOTSTRAP, rawModeRefused: true }, onResize: parent.terminal.onResize },
      () => 5,
    );
    expect(() => host.stdio.terminalInput?.setRaw(true)).toThrow(NotImplementedError);
    expect(host.stdio.terminalInput?.raw).toBe(false);
    host.stdio.terminalInput?.setRaw(false);
    const child = host.childTerminal(host.stdio);
    expect(child?.bootstrap).toEqual({ ...BOOTSTRAP, rawModeRefused: true });
    expect(child?.post).toBeUndefined();
    expect(parent.posted).toEqual([]);
  });
});

describe('a spawnSync child refusing raw mode', () => {
  // The Worker bootstrap and the node entry can be different bundle copies of this package.
  it('is told apart from another bundle copy of the refusal', async () => {
    const own = await import('./process-stdin-reader.ts');
    vi.resetModules();
    const copy = await vi.importActual<typeof own>('./process-stdin-reader.ts');
    expect(copy.refuseRawMode).not.toBe(own.refuseRawMode);
    expect(own.refusesRawMode(copy.refuseRawMode)).toBe(true);
    expect(own.refusesRawMode(() => {})).toBe(false);
    expect(() => copy.refuseRawMode('start')).not.toThrow();
    expect(() => copy.refuseRawMode('reset')).not.toThrow();
    expect(() => copy.refuseRawMode(true)).toThrow('setRawMode in a spawnSync child');
  });
});
