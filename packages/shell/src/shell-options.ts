import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import type { NpxContext } from './commands/npx.ts';
import type { ShellProcesses } from './processes.ts';
import type { FileExecutor } from './sh-file.ts';
import type { ShLine } from './sh-invocation.ts';
import type { ShellCommand } from './types.ts';

/**
 * Runs a resolved VFS Node entry and resolves its exit (ADR-0137/0362).
 * Receives the normalized absolute entry path, post-glob argv, and command
 * context (stdout/stderr/cwd/env/signal). The public name is retained for
 * compatibility with existing hosts.
 */
export type BinExecutor = FileExecutor;

export interface ShellOptions {
  cwd?: string;
  env?: Record<string, string>;
  /** Instance-local file namespace; omitted calls resolve the ambient sync mirror. */
  fileSystem?: FsSync;
  /** Host Node executor (ADR-0137/0362). Without it a Node entry exits 126. */
  execBin?: BinExecutor;
  /** Starts this machine's `sh` on a file (`$0`, args) as a process (ADR-0618); unset: it runs in a fresh Shell. */
  execSh?: BinExecutor;
  /** Host policy boundary for every authoritative VFS mutation. */
  mutationGuard?: VfsMutationGuard;
  /** Synchronous namespace policy; never acquires the mutation FIFO. */
  assertPortablePaths?: (absolutePaths: readonly string[]) => void;
  /** Host policy at actual dispatch, after expansion and short-circuit selection. */
  assertCommand?: (name: string, args: readonly string[]) => void;
  /** False rejects every background operator before any command starts. */
  allowBackground?: boolean;
  /** The machine's processes: `&` adds to them, `kill` signals them. Absent: this shell's own jobs only. */
  processes?: ShellProcesses;
  /** The host runs one process at a time, in one realm: `xargs -P` starts no second one. */
  oneProcess?: boolean;
  /**
   * True: this Shell is `/bin/sh` (child_process `sh -c`) and finds a bare name
   * as dash's `execvp`: `PATH` only, past a file whose interpreter is absent.
   * The terminal (default) adds the upward `node_modules/.bin` and, as bash,
   * reports the first `PATH` hit's bad interpreter.
   */
  binSh?: boolean;
  /**
   * True: this Shell is one command started as a program (child_process `spawn('which', …)`): the
   * command itself is given, not searched; `which` knows no builtin and searches `PATH` alone.
   */
  program?: boolean;
  /**
   * Set: this Shell runs a sh or bash process, named so (`$0`) in its diagnostics. Unset:
   * a terminal's bash, which starts anew after `exit`.
   */
  shName?: string;
  /** Parameters, options and the selected bash executable, if any. */
  sh?: Pick<ShLine, 'params' | 'options' | 'bash'> & { readonly deaf?: boolean };
  /** This Shell is a process of its own: `exec` hands it to the program (`CommandContext.replaces`). */
  process?: boolean;
  /** The account's id: a typed line's `$UID` and `$EUID`. Unset: they have no value, and an expression refuses them. */
  uid?: number;
  /** The host provides npx as a file on PATH. */
  externalNpx?: boolean;
  /** npm's own npx, for what the project has no program for; without it those forms are refused. */
  npxPackages?: ShellCommand;
  /** npm's script environment and working directory for a locally resolved program. */
  npxContext?: NpxContext;
}
