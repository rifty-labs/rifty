import type { ProcessExit, ProcessExitSignal, SignalName, StdinState } from '@riftydev/io';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import type { CommandProcess } from './processes.ts';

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
}

export type { ProcessExit, ProcessExitSignal };

/** Built-ins return a status; process-backed commands preserve the exact exit. */
export type ShellCommandResult = number | ProcessExit;

export interface CommandContext {
  cwd: string;
  /** The name the command was started by (its argv[0]: `./shlink` for sh through a link). */
  readonly argv0?: string;
  env: Record<string, string>;
  /** File namespace owned by this shell invocation. */
  readonly fileSystem?: FsSync;
  stdout: Writer;
  stderr: Writer;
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
  /** stdout targets a shell file redirect rather than a pipe. */
  readonly stdoutIsFile?: boolean;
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
  /** Where a program joins the terminal's foreground; a background job has none. */
  readonly foreground?: ForegroundSignals;
  /** The job it is in, or a program that is its parent; absent: the terminal's shell. */
  readonly process?: CommandProcess;
  /** {@link RunOptions.hostRun} of the line this command is in; a background job keeps it. */
  readonly hostRun?: unknown;
  /** Host policy boundary for authoritative VFS mutations. */
  readonly mutationGuard?: VfsMutationGuard;
  /** Namespace policy over one complete absolute-path plan. */
  readonly assertPortablePaths?: (absolutePaths: readonly string[]) => void | Promise<void>;
}

export type ShellCommand = (args: string[], ctx: CommandContext) => Promise<ShellCommandResult>;
