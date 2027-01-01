import type { ProcessExit, ProcessExitSignal, SignalName, StdinState } from '@riftydev/io';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import type { CommandProcess, ShellProcesses, Waited } from './processes.ts';

/**
 * Public types for the shell.
 *
 * `ShellCommand` is the contract for both built-ins and user-registered
 * commands. The context is built per-invocation by the shell.
 */

export interface Writer {
  /**
   * Strings are display/text writes (encoded once at the sink); `Uint8Array`
   * flows through capture → pipes → redirects byte-identically (ADR-0198).
   */
  write(chunk: string | Uint8Array): void;
}

/**
 * Async stdin reader. `read()` resolves a chunk, or `null` at EOF — mirrors the
 * WASI `fd_read` `onStdin` model (ADR-0049). Absent on the context ⇒ no input is
 * connected; a filter that needs stdin must error cleanly, never silently stub
 * (ADR-0089).
 */
export interface StdinReader {
  /**
   * `signal` aborted: the reader left; a source that honors it keeps the bytes.
   * `length`: the reader's buffer; a source that honors it keeps the rest.
   * Once ended, every read resolves `null` (a terminal's `^D` is `null` for one read).
   * A command's `ctx.stdin`: a read with no `signal` rejects once `ctx.signal` aborts.
   * The bytes are the reader's only until the source's next read, whoever makes it: a source may
   * fill the same buffer again; who keeps them longer copies.
   */
  read(signal?: AbortSignal, length?: number): Promise<Uint8Array | null>;
  /** What a read would find now, taking nothing. Absent: a program that polls this input fails loudly. */
  ready?(): StdinState | Promise<StdinState>;
}

/** The terminal behind a stage's stdin (ADR-0619): its termios raw/cooked flag. */
export interface TerminalInput {
  readonly raw: boolean;
  setRaw(raw: boolean): void;
}

/** Current terminal grid, in character cells. */
export interface TerminalSize {
  readonly cols: number;
  readonly rows: number;
}

/** Run-scoped source of current and future foreground terminal dimensions. */
export interface TerminalResizeSource {
  current(): TerminalSize;
  subscribe(listener: (size: TerminalSize) => void): () => void;
}

/** A terminal's signals to the programs in its foreground (Ctrl-C, Ctrl-\), each time anew. */
export interface ForegroundSignals {
  /** What a cancelled run's programs get before their hard end. */
  readonly ending: SignalName;
  /** Adds a program; the returned call takes it out, told the signal it died of. */
  join(deliver: (signal: SignalName) => void): (diedOf: string | null) => void;
  /** Of a `sh`'s own programs: the one it is itself in, which what it `exec`s joins in its place. */
  readonly outer?: ForegroundSignals;
}

export type { ProcessExit, ProcessExitSignal };

/** Built-ins return a status; process-backed commands preserve the exact exit. */
export type ShellCommandResult = number | ProcessExit;

/** What fd 1 or 2 is open on: a stream's `stat` mode, 0 when unknown; a file, by absolute path and `ino`. */
export type Output = number | '/dev/null' | readonly [path: string, ino: number];
export type Outputs = readonly [stdout: Output, stderr: Output];

export interface CommandContext {
  /** Physical program reached by PATH, distinct from argv[0]. */
  readonly executable?: string;
  readonly diagnosticPrefix?: string;
  cwd: string;
  /** The name the command was started by (its argv[0]: `./shlink` for sh through a link). */
  readonly argv0?: string;
  env: Record<string, string>;
  /** File namespace owned by this shell invocation. */
  readonly fileSystem?: FsSync;
  /** Lost by a handler that threw or was left behind; one that returned may still report. */
  stdout: Writer;
  stderr: Writer;
  /** A `sh` writes through them from here on: its jobs outlive a handler left behind. */
  readonly lendOutput?: () => void;
  /** Present when input is connected (pipe RHS, `<` redirect, interactive). */
  readonly stdin?: StdinReader;
  /**
   * `true` when this command's stdout is an interactive terminal. Absent/false
   * ⇒ a redirect / pipe / non-TTY sink. Gate `--color=auto` SGR and column
   * width on this (ADR-0089): emitting SGR into a file/stream corrupts it.
   */
  readonly isTTY?: boolean;
  /** `true` when its stderr is the terminal (`2>f`, `2>&1 | …`: not). */
  readonly stderrIsTTY?: boolean;
  /** What its stdout and stderr are open on; a terminal's says nothing. */
  readonly outputs?: Outputs;
  /** Terminal width / height when {@link isTTY}; consumers fall back to 80×24. */
  readonly cols?: number;
  readonly rows?: number;
  /** Present only for an interactive foreground sink. */
  readonly terminal?: TerminalResizeSource;
  /** Present only when {@link stdin} is the terminal itself (no pipe, no `<`). */
  readonly terminalInput?: TerminalInput;
  /**
   * Aborts when the foreground command is cancelled (Ctrl+C / SIGINT). A
   * long-running command observes this to return early (conventionally exit
   * `130`); absent ⇒ never cancelled (ADR-0089).
   */
  readonly signal?: AbortSignal;
  /** Started ignoring INT (`trap '' INT`). */
  readonly ignoresInt?: boolean;
  /** Where a program joins the terminal's foreground; a background job has none. */
  readonly foreground?: ForegroundSignals;
  /** The shell's process table: where it makes a waiting command a process of the machine's. */
  readonly table?: Pick<ShellProcesses, 'command'>;
  /** The job it is in, or a program that is its parent; absent: the terminal's shell. */
  readonly process?: CommandProcess;
  /** {@link RunOptions.hostRun} of the line this command is in; a background job keeps it. */
  readonly hostRun?: unknown;
  /** `exec`: the program takes the shell's `process`, where a host can do that, or its `place` alone. */
  readonly replaces?: 'process' | 'place';
  /** Host policy boundary for authoritative VFS mutations. */
  readonly mutationGuard?: VfsMutationGuard;
  /** Namespace policy over one complete absolute-path plan. */
  readonly assertPortablePaths?: (absolutePaths: readonly string[]) => void | Promise<void>;
}

export type ShellCommand = (args: string[], ctx: CommandContext) => Promise<ShellCommandResult>;

/** Stream identifier for `RunOptions.onChunk`. */
export type ChunkStream = 'stdout' | 'stderr';

/**
 * Per-call options for `Shell.run`.
 *
 * `onChunk` fires synchronously, before capture, for what reaches the run's own
 * stdout and stderr as it is written; redirected and piped output does not. Keep
 * it fast. Optional and additive — omitting it preserves the blob-at-the-end contract.
 */
export interface RunOptions {
  readonly onChunk?: (chunk: string, stream: ChunkStream) => void;
  /** The same output as {@link onChunk}, as the exact bytes written (a pipe to a process). */
  readonly onOutput?: (bytes: Uint8Array, stream: ChunkStream) => void;
  /**
   * Host-supplied cancellation (Ctrl+C / SIGINT). When it fires, `run` aborts
   * its internal per-run controller and resolves with exit `130` even if a
   * handler never returns on its own (a `vite`/`node http` dev server) — the
   * foreground complement to background `&`. Cooperative, not a hard kill: the
   * handler observes `ctx.signal` and winds down (ADR-0089).
   */
  readonly signal?: AbortSignal;
  /**
   * Keep an aborted run owned until its command handler settles. Hosts that
   * supervise a physical child use this so teardown cannot acknowledge before
   * the child's exit event (ADR-0230). Default keeps the prompt-abort contract.
   */
  readonly awaitAbortSettlement?: boolean;
  /**
   * Whether the run's stdout sink is an interactive terminal. Propagated to
   * `ctx.isTTY` for non-redirected segments (a redirected/piped child always
   * gets a non-TTY context). Default `false` — the color-safe default (GNU
   * `--color=auto` emits no SGR when unsure).
   */
  readonly isTTY?: boolean;
  /** The same for stderr; default: the run has a terminal at all (stdout's or stdin's). */
  readonly stderrIsTTY?: boolean;
  /** {@link CommandContext.outputs} of the run's own; default: pipes, its host collects them. */
  readonly outputs?: Outputs;
  readonly cols?: number;
  readonly rows?: number;
  /** Run-scoped live terminal dimensions for foreground process propagation. */
  readonly terminal?: TerminalResizeSource;
  readonly stdin?: CommandContext['stdin'];
  /** The terminal's line discipline when {@link stdin} reads it (ADR-0619). */
  readonly terminalInput?: TerminalInput;
  /** The terminal's signals to this run's foreground programs. */
  readonly foreground?: ForegroundSignals;
  /** The shell ends with this run, as `bash -c`'s: its EXIT action is part of the run. */
  readonly last?: boolean;
  /** The file the text is of: a refusal of the text names it. */
  readonly file?: string;
  /** Install or remove the shell process's SIGINT listener. */
  readonly listenInt?: (listener: (() => void) | undefined) => void;
  /** The process this shell is, when it is not the terminal's own. */
  readonly process?: number;
  /** The machine's process that one runs in, where it is the shell's alone. */
  readonly machine?: number;
  /** It stands beside that process, not in its place (the last command of a `bash -c`). */
  readonly beside?: boolean;
  /** {@link CommandProcess.waited} of it. */
  readonly waited?: Waited;
  /** The host's own mark of this run, handed to its commands as is, however late they start. */
  readonly hostRun?: unknown;
}
