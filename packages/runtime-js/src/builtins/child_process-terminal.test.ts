/**
 * The terminal relay one parent runs for its child (ADR-0619): own frames tagged with the
 * child's pid, descendants' passed as tagged, the reset Node's exit performs, nothing
 * after the child's end. Node v24.16.0 under a PTY: evidence `node-child-raw-signal-restore.txt`,
 * `node-child-restore-orig.txt` (terminal-tty/inherit). The real kernel handle and real
 * Workers run in `tests/browser-unit/terminal-tty-inherit.spec.ts`.
 */
import { EventEmitter } from '@riftydev/io';
import type { ProcessHandle, TtyModeListener } from '@riftydev/kernel';
import { NotImplementedError } from '@riftydev/vfs';
import { describe, expect, it } from 'vitest';
import {
  type ChildTerminal,
  bindChildTerminal,
  hostChildTerminal,
  hostTerminalStdio,
} from './child_process-terminal.ts';
import { TTY_MODE } from './tty-classes.ts';

const BOOTSTRAP = { stdinIsTTY: true, stdoutIsTTY: true, stderrIsTTY: true, cols: 80, rows: 24 };

/** The Worker child's side of the handle: its mode frames, resizes and end. */
function workerChild(pid = 7) {
  const modes = new Set<TtyModeListener>();
  const resized: [number, number][] = [];
  const handle = Object.assign(new EventEmitter(), {
    kind: 'worker' as const,
    pid,
    onTtyMode(listener: TtyModeListener) {
      modes.add(listener);
      return () => void modes.delete(listener);
    },
    resize(cols: number, rows: number) {
      resized.push([cols, rows]);
      return true;
    },
  });
  return {
    handle: handle as unknown as ProcessHandle,
    resized,
    frame(raw: boolean | null, from?: number) {
      for (const listener of modes) listener(raw, from);
    },
    exit(code: number | null, signal: string | null = null) {
      handle.emit('exit', code, signal);
    },
    peerError() {
      handle.emit('peererror', new Error('worker peer failed'));
    },
  };
}

/** The parent's terminal: the frames it posts up, the resizes it delivers. */
function parentTerminal() {
  const posted: [boolean | null, number | undefined][] = [];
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
  it("tags the child's own frames with its pid and passes a descendant's as tagged", () => {
    const child = workerChild(7);
    const parent = parentTerminal();
    bindChildTerminal(child.handle, parent.terminal);
    child.frame(true);
    child.frame(true, 9);
    child.frame(null, 9);
    child.frame(false);
    expect(parent.posted).toEqual([
      [true, 7],
      [true, 9],
      [null, 9],
      [false, 7],
    ]);
  });

  it.each([
    ['exit code 0', 0, null],
    ['exit code 1', 1, null],
    ['SIGINT', null, 'SIGINT'],
    ['SIGTERM', null, 'SIGTERM'],
  ])('resets a child that changed the mode at %s', (_name, code, signal) => {
    const child = workerChild(7);
    const parent = parentTerminal();
    bindChildTerminal(child.handle, parent.terminal);
    child.frame(true);
    child.exit(code, signal);
    expect(parent.posted).toEqual([
      [true, 7],
      [null, 7],
    ]);
  });

  it.each(['SIGKILL', 'SIGHUP', 'SIGQUIT'])(
    'sends no reset when the child dies by %s',
    (signal) => {
      const child = workerChild(7);
      const parent = parentTerminal();
      bindChildTerminal(child.handle, parent.terminal);
      child.frame(true);
      child.exit(null, signal);
      expect(parent.posted).toEqual([[true, 7]]);
    },
  );

  it('sends no reset for a child whose only frames were its descendants', () => {
    const child = workerChild(7);
    const parent = parentTerminal();
    bindChildTerminal(child.handle, parent.terminal);
    child.frame(true, 9);
    child.exit(0);
    expect(parent.posted).toEqual([[true, 9]]);
  });

  it('on peer death sends no reset and stops relaying and resizing', () => {
    const child = workerChild(7);
    const parent = parentTerminal();
    bindChildTerminal(child.handle, parent.terminal);
    child.frame(true);
    child.peerError();
    child.exit(0);
    child.frame(false);
    parent.resize(100, 24);
    expect(parent.posted).toEqual([[true, 7]]);
    expect(child.resized).toEqual([]);
    expect(parent.listening()).toBe(0);
  });

  it('forwards resizes until the exit, and relays no frame after it', () => {
    const child = workerChild(7);
    const parent = parentTerminal();
    bindChildTerminal(child.handle, parent.terminal);
    parent.resize(100, 24);
    child.exit(0);
    parent.resize(120, 30);
    child.frame(true);
    child.frame(null, 9);
    expect(child.resized).toEqual([[100, 24]]);
    expect(parent.posted).toEqual([]);
    expect(parent.listening()).toBe(0);
  });

  it('a child off the terminal input (no post) gets resizes only', () => {
    const child = workerChild(7);
    const parent = parentTerminal();
    bindChildTerminal(child.handle, { bootstrap: BOOTSTRAP, onResize: parent.terminal.onResize });
    child.frame(true);
    parent.resize(90, 20);
    child.exit(0);
    expect(parent.posted).toEqual([]);
    expect(child.resized).toEqual([[90, 20]]);
  });
});

describe('a host program on the terminal (sh)', () => {
  it('posts a mode change once, with its own pid, as libuv changes a mode once', () => {
    const parent = parentTerminal();
    const stdio = hostTerminalStdio(parent.terminal, () => 5);
    stdio.terminalInput?.setRaw(false);
    stdio.terminalInput?.setRaw(true);
    stdio.terminalInput?.setRaw(true);
    expect(stdio.terminalInput?.raw).toBe(true);
    expect(parent.posted).toEqual([[true, 5]]);
  });

  it("hands its child the parent's mode channel and live size, until it closes", () => {
    const parent = parentTerminal();
    const stdio = hostTerminalStdio(parent.terminal, () => 5);
    const childTerminal = hostChildTerminal(stdio);
    expect(childTerminal?.bootstrap).toEqual(BOOTSTRAP);
    childTerminal?.post?.(true, 9);
    expect(parent.posted).toEqual([[true, 9]]);
    const sizes: [number, number][] = [];
    const stop = childTerminal?.onResize?.((cols, rows) => sizes.push([cols, rows]));
    parent.resize(100, 30);
    expect(hostChildTerminal(stdio)?.bootstrap).toMatchObject({ cols: 100, rows: 30 });
    stop?.();
    stdio.close();
    parent.resize(120, 40);
    expect(sizes).toEqual([[100, 30]]);
    expect(parent.listening()).toBe(0);
  });

  it('gives a child of a program with neither input nor output on the terminal none', () => {
    expect(hostChildTerminal({})).toBeUndefined();
    const parent = parentTerminal();
    const outputOnly = hostTerminalStdio(
      { bootstrap: { ...BOOTSTRAP, stdinIsTTY: false }, onResize: parent.terminal.onResize },
      () => 5,
    );
    expect(outputOnly.terminalInput).toBeUndefined();
    expect((outputOnly.terminalInput as { [TTY_MODE]?: unknown } | undefined)?.[TTY_MODE]).toBe(
      undefined,
    );
    expect(hostChildTerminal(outputOnly)?.bootstrap).toEqual({
      ...BOOTSTRAP,
      stdinIsTTY: false,
    });
  });

  it("refuses raw mode on a spawnSync child's terminal and passes the refusal on", () => {
    const parent = parentTerminal();
    const stdio = hostTerminalStdio(
      { bootstrap: { ...BOOTSTRAP, rawModeRefused: true }, onResize: parent.terminal.onResize },
      () => 5,
    );
    expect(() => stdio.terminalInput?.setRaw(true)).toThrow(NotImplementedError);
    expect(stdio.terminalInput?.raw).toBe(false);
    stdio.terminalInput?.setRaw(false);
    const child = hostChildTerminal(stdio);
    expect(child?.bootstrap).toEqual({ ...BOOTSTRAP, rawModeRefused: true });
    expect(child?.post).toBeUndefined();
    expect(parent.posted).toEqual([]);
  });
});
