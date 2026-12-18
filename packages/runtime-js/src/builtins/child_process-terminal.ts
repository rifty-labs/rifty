/**
 * A child on its parent's terminal (ADR-0619): Node's children share the tty by fd; a
 * rifty child gets the TTY bootstrap, and its `setRawMode` frames travel up its parents'
 * control channels, tagged with its pid, to the owner's one line discipline.
 */
import { type ProcessHandle, observeProcessTerminalOutcome } from '@riftydev/kernel';
import type { NodeEntryTerminalBootstrap } from './node-entry-runtime-config.ts';
import { refuseRawMode } from './process-stdin-reader.ts';
import { TTY_MODE, type TtyModePost } from './tty-classes.ts';

export interface ChildTerminal {
  readonly bootstrap: NodeEntryTerminalBootstrap;
  /** The parent's mode channel; only when the child's fd 0 is the terminal. */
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
 * Relays the child's mode frames (its own tagged with its pid, its descendants' as
 * tagged), sends its reset at an exit that resets, forwards resizes; all stop at its end.
 */
export function bindChildTerminal(handle: ProcessHandle, terminal: ChildTerminal): void {
  if (handle.kind !== 'worker') return;
  const { post, onResize } = terminal;
  const stops: (() => void)[] = [];
  let changed = false;
  if (post) {
    stops.push(
      handle.onTtyMode((raw, pid) => {
        if (pid === undefined) changed = true;
        post(raw, pid ?? handle.pid);
      }),
    );
  }
  if (onResize) stops.push(onResize((cols, rows) => void handle.resize(cols, rows)));
  observeProcessTerminalOutcome(handle, (outcome) => {
    for (const stop of stops) stop();
    if (post && changed && outcome.kind === 'exit' && resetsAtExit(outcome.code, outcome.signal)) {
      post(null, handle.pid);
    }
  });
}

export interface TerminalSize {
  readonly cols: number;
  readonly rows: number;
}

/** A host program's stdio on the terminal, in the shell's terms (`isTTY` sink, `terminalInput`). */
export interface HostTerminalStdio {
  /** fds 1/2 are the terminal: its size now and to come. */
  readonly terminal?: {
    current(): TerminalSize;
    subscribe(listener: (size: TerminalSize) => void): () => void;
  };
  /** fd 0 is the terminal; carries the mode channel its children relay into. */
  readonly terminalInput?: { readonly raw: boolean; setRaw(raw: boolean): void };
}

/** `terminal` as a host program (pid `pid`) sees it; `close` ends its size watch. */
export function hostTerminalStdio(
  terminal: ChildTerminal,
  pid: () => number,
): HostTerminalStdio & { close(): void } {
  const { bootstrap, onResize } = terminal;
  // A spawnSync child's terminal: no owner applies a mode, so its sh refuses as it does.
  const post = bootstrap.stdinIsTTY && bootstrap.rawModeRefused ? refuseRawMode : terminal.post;
  let size: TerminalSize = { cols: bootstrap.cols, rows: bootstrap.rows };
  const listeners = new Set<(size: TerminalSize) => void>();
  const close =
    onResize?.((cols, rows) => {
      size = { cols, rows };
      for (const listener of listeners) listener(size);
    }) ?? (() => {});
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
    [TTY_MODE]: post,
  };
  return {
    ...(bootstrap.stdoutIsTTY
      ? {
          terminal: {
            current: () => size,
            subscribe(listener: (size: TerminalSize) => void) {
              listeners.add(listener);
              return () => void listeners.delete(listener);
            },
          },
        }
      : {}),
    ...(post ? { terminalInput } : {}),
    close,
  };
}

/** The terminal a host program's child takes from the stdio the program gives it. */
export function hostChildTerminal(stdio: HostTerminalStdio): ChildTerminal | undefined {
  const mode = (stdio.terminalInput as { [TTY_MODE]?: TtyModePost } | undefined)?.[TTY_MODE];
  const screen = stdio.terminal;
  if (mode === undefined && screen === undefined) return undefined;
  const rawModeRefused = mode === refuseRawMode;
  const post = rawModeRefused ? undefined : mode;
  const size = screen?.current() ?? { cols: 80, rows: 24 };
  return {
    bootstrap: {
      stdinIsTTY: mode !== undefined,
      stdoutIsTTY: screen !== undefined,
      stderrIsTTY: screen !== undefined,
      cols: size.cols,
      rows: size.rows,
      ...(rawModeRefused ? { rawModeRefused } : {}),
    },
    ...(post ? { post } : {}),
    ...(screen
      ? { onResize: (listener) => screen.subscribe((next) => listener(next.cols, next.rows)) }
      : {}),
  };
}
