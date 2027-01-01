/**
 * A child on its parent's terminal (ADR-0619): Node's children share the tty by fd; a
 * rifty child gets the TTY bootstrap, and its mode events (its start, `setRawMode`, its
 * reset) travel up its parents' control channels, tagged with its pid, to the owner's one
 * line discipline.
 */
import { type ProcessHandle, observeProcessTerminalOutcome } from '@riftydev/kernel';
import { NO_TERMINAL, type NodeEntryTerminalBootstrap } from './node-entry-runtime-config.ts';
import { refuseRawMode } from './process-stdin-reader.ts';
import { type Outputs, PIPE, TTY } from './stdio-fd-source.ts';
import type { TtyModePost } from './tty-classes.ts';

export interface ChildTerminal {
  readonly bootstrap: NodeEntryTerminalBootstrap;
  /** The parent's mode channel, when it has one: Node resets the tty through any TTY fd. */
  readonly post?: TtyModePost;
  /** The terminal's size changes; only when a child output fd is the terminal. */
  readonly onResize?: (listener: (cols: number, rows: number) => void) => () => void;
}

/**
 * Node resets the tty at exit, on SIGINT and SIGTERM (its handlers); a SIGKILL/HUP/QUIT
 * death does not, nor does a Worker's peer death (it runs no handler either).
 */
function resetsAtExit(code: unknown, signal: unknown): boolean {
  return code !== null || signal === 'SIGINT' || signal === 'SIGTERM';
}

/**
 * Relays the child's mode events (its own tagged with its pid, its descendants' as tagged),
 * sends its reset at an exit that resets once it started on the terminal, forwards resizes;
 * all stop at its end.
 */
export function bindChildTerminal(handle: ProcessHandle, terminal: ChildTerminal): void {
  if (handle.kind !== 'worker') return;
  const { post, onResize } = terminal;
  const stops: (() => void)[] = [];
  let started = false;
  if (post) {
    stops.push(
      handle.onTtyMode((mode, pid) => {
        if (pid === undefined && mode === 'start') started = true;
        post(mode, pid ?? handle.pid);
      }),
    );
  }
  if (onResize) stops.push(onResize((cols, rows) => void handle.resize(cols, rows)));
  observeProcessTerminalOutcome(handle, (outcome) => {
    for (const stop of stops) stop();
    if (post && started && outcome.kind === 'exit' && resetsAtExit(outcome.code, outcome.signal)) {
      post('reset', handle.pid);
    }
  });
}

export interface TerminalSize {
  readonly cols: number;
  readonly rows: number;
}

/** A host program's stdio on the terminal, in the shell's terms (`isTTY` sink, `terminalInput`). */
export interface HostTerminalStdio {
  /** fd 1 is the terminal: its size now and to come. */
  readonly terminal?: {
    current(): TerminalSize;
    subscribe(listener: (size: TerminalSize) => void): () => void;
  };
  /** fd 2 is the terminal. */
  readonly stderrIsTTY?: boolean;
  readonly outputs?: Outputs;
  /** fd 0 is the terminal: its mode. */
  readonly terminalInput?: { readonly raw: boolean; setRaw(raw: boolean): void };
}

/**
 * `given` as a host program (pid `pid`, not a Node process: no start, no reset) sees it;
 * `childTerminal` is the one a child takes from the stdio the program gives it;
 * `close` ends its size watch.
 */
export function hostTerminalStdio(
  given: ChildTerminal | undefined,
  pid: () => number,
): {
  readonly stdio: HostTerminalStdio;
  childTerminal(stdio: HostTerminalStdio): ChildTerminal | undefined;
  close(): void;
} {
  const terminal: ChildTerminal = given ?? { bootstrap: NO_TERMINAL };
  const { bootstrap, onResize } = terminal;
  // A spawnSync child's terminal: no owner applies a mode, so its sh refuses as it does.
  const refused = bootstrap.stdinIsTTY && bootstrap.rawModeRefused === true;
  const post = refused ? refuseRawMode : terminal.post;
  let size: TerminalSize = { cols: bootstrap.cols, rows: bootstrap.rows };
  const listeners = new Set<(size: TerminalSize) => void>();
  const close =
    onResize?.((cols, rows) => {
      size = { cols, rows };
      for (const listener of listeners) listener(size);
    }) ?? (() => {});
  const screen = {
    current: () => size,
    subscribe(listener: (size: TerminalSize) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  let raw = false;
  const terminalInput = {
    get raw() {
      return raw;
    },
    setRaw(next: boolean) {
      if (next === raw) return;
      post?.(next, pid());
      raw = next;
    },
  };
  return {
    stdio: {
      ...(bootstrap.stdoutIsTTY ? { terminal: screen } : {}),
      stderrIsTTY: bootstrap.stderrIsTTY,
      outputs: bootstrap.outputs,
      ...(bootstrap.stdinIsTTY && post ? { terminalInput } : {}),
    },
    childTerminal(stdio) {
      const stdinIsTTY = stdio.terminalInput !== undefined;
      const stdoutIsTTY = stdio.terminal !== undefined;
      const stderrIsTTY = stdio.stderrIsTTY === true;
      const { outputs } = stdio;
      if (!stdinIsTTY && !stdoutIsTTY && !stderrIsTTY && !outputs) return undefined;
      const now = (stdio.terminal ?? screen).current();
      return {
        bootstrap: {
          stdinIsTTY,
          stdoutIsTTY,
          stderrIsTTY,
          cols: now.cols,
          rows: now.rows,
          outputs,
          ...(refused && stdinIsTTY ? { rawModeRefused: true } : {}),
        },
        ...(terminal.post && !refused ? { post: terminal.post } : {}),
        ...(stdinIsTTY || stdoutIsTTY || stderrIsTTY
          ? { onResize: (listener) => screen.subscribe((next) => listener(next.cols, next.rows)) }
          : {}),
      };
    },
    close,
  };
}

/** fds 1 and 2 of a child on `terminal`, as a Worker child takes them: a TTY fd is the terminal. */
export function childOutputs(terminal: ChildTerminal | undefined): Outputs {
  const { stdoutIsTTY, stderrIsTTY, outputs = [PIPE, PIPE] } = terminal?.bootstrap ?? NO_TERMINAL;
  return [stdoutIsTTY ? TTY : outputs[0], stderrIsTTY ? TTY : outputs[1]];
}
