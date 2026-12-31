/**
 * One command-selection authority for execution and live discovery (ADR-0362).
 *
 * Terminal: registered commands win. Explicit paths address regular VFS files
 * directly; bare names search the `PATH` of the command's environment (POSIX),
 * then the ancestor `node_modules/.bin` directories (rifty's older lookup, kept
 * last so a typed command resolves as before).
 * `/bin/sh` (dash): its builtins win; every other registered command is a
 * program file in each program dir, found in `PATH` order beside VFS files.
 * Every lookup reads the current filesystem — installs and cwd changes are
 * visible immediately. A path or `PATH` candidate is walked as execve walks it
 * (`reach`: a link followed where it stands, `..` after it physical); the file
 * is handed on by the pathname as written (`entry/name`), as dash execs a PATH
 * hit; the executable bit is carried, not enforced (ADR-0596), but a bash script without it is
 * passed over (bash's search, execvp's EACCES), its first one kept as the answer when nothing runs.
 * Naming a command (`command -v`, `which`) takes the first such hit, as starting one in bash does;
 * only dash's start (`run`: execvp) goes on past a file whose `#!` interpreter does not start.
 */

import type { FsSync } from '@riftydev/vfs';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import {
  CORE_COMMAND_NAMES,
  DASH_BUILTIN_NAMES,
  SHELL_RUN_PROGRAM_NAMES,
} from './command-names.ts';
import {
  deniedBash,
  executable,
  interpreterFault,
  pathDirectories,
  programDirName,
} from './executable-file.ts';
import { reach, spellings } from './program-dirs.ts';
import type { ShellCommand } from './types.ts';

export type CommandResolution =
  /** `spelled`: `/bin/sh` found it on `PATH`, a program of this machine. */
  | { readonly kind: 'registered'; readonly command: ShellCommand; readonly spelled?: string }
  | {
      readonly kind: 'file';
      /** Where execve reached it: what opens. */
      readonly path: string;
      /** The pathname as written (`entry/name` on `PATH`): what the program sees. */
      readonly spelled: string;
      readonly source: 'direct' | 'path' | 'bin';
      /** A bash script without its execute bit: the error of a start, not a program. */
      readonly denied?: boolean;
      /** The upward `.bin` search's first file of the name, passed over: npx's bin directory. */
      readonly passed?: string;
    }
  | {
      readonly kind: 'miss';
      readonly reason: MissReason;
    };
/** `denied`: execve's EACCES at the `#!` interpreter of each file found. */
export type MissReason =
  | 'bare'
  | 'missing-path'
  | 'not-directory'
  | 'directory'
  | 'loop'
  | 'denied';

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

function parentPath(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash <= 0 ? '/' : path.slice(0, slash);
}

/** The regular file at `path` (absent or a non-file: `undefined`). */
function regularFile(fs: FsSync, path: string): { mode?: number } | undefined {
  try {
    const stat = fs.statSync(path);
    return stat.isFile ? stat : undefined;
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}

export class CommandResolver {
  constructor(
    private readonly registered: ReadonlyMap<string, ShellCommand>,
    private readonly fileSystem: () => FsSync,
    /** `/bin/sh`'s search: `PATH` only, a program dir's program among its files. */
    private readonly binSh = false,
  ) {}

  resolve(
    name: string,
    cwd: string,
    env: Readonly<Record<string, string>> = {},
    /** Programs only: `exec`. */
    exec = false,
    /** What a dash starts: past a file whose interpreter does not start (execvp). */
    run = false,
  ): CommandResolution {
    if (this.binSh) return this.resolveBinSh(name, cwd, env, exec, run);
    // bash is a file on PATH: a project's own may come first, and `$BASH` is the one found.
    const command = name === 'bash' ? undefined : this.registered.get(name);
    if (command) return { kind: 'registered', command };

    if (name.includes('/')) return this.resolveDirect(name, cwd, run);
    if (run && env.PATH !== undefined) {
      const found = this.resolveProgram(name, cwd, env, run, exec);
      if (found.kind !== 'miss') return found;
      const bin = this.resolveBin(name, cwd, run);
      return bin.kind === 'file' && !bin.denied ? bin : found;
    }
    return this.resolvePath(name, cwd, env) ?? this.resolveBin(name, cwd, run);
  }

  /**
   * How a search takes a file it found, the one rule of each: fit; `denied`, passed over for its
   * execute bit; or execve's error at its interpreter, which a dash's start (`run`) goes on past.
   */
  private verdict(
    found: { readonly path: string; readonly stat?: { mode?: number } },
    cwd: string,
    run = false,
  ): 'fit' | 'denied' | 'ENOENT' | 'EACCES' {
    const fs = this.fileSystem();
    // A typed line stops at a broken one without its bit (path-and-exec-file.test.ts).
    if (deniedBash(fs, found, this.binSh || run)) return 'denied';
    return (run && interpreterFault(fs, cwd, found.path)) || 'fit';
  }

  /** A registered command that is also a program file (`cat`, `echo`, `node`, `ps`); not `cd`, `help`. */
  private program(name: string): ShellCommand | undefined {
    const command = this.registered.get(name);
    if (command === undefined) return undefined;
    const own = (CORE_COMMAND_NAMES as readonly string[]).includes(name);
    return !own || SHELL_RUN_PROGRAM_NAMES.has(name) ? command : undefined;
  }

  private resolveBinSh(
    name: string,
    cwd: string,
    env: Readonly<Record<string, string>>,
    exec: boolean,
    run: boolean,
  ): CommandResolution {
    const builtin = !exec && DASH_BUILTIN_NAMES.has(name) ? this.registered.get(name) : undefined;
    if (builtin) return { kind: 'registered', command: builtin };
    return this.resolveProgram(name, cwd, env, run, exec);
  }

  /** A file or this machine's program on `PATH`; no builtin, no upward `.bin`. `run`: execvp's. */
  resolveProgram(
    name: string,
    cwd: string,
    env: Readonly<Record<string, string>>,
    run = false,
    exec = false,
  ): CommandResolution {
    if (name.includes('/')) return this.resolveDirect(name, cwd, run);
    const fs = this.fileSystem();
    // What stands there without running: the search goes on, the last one is the error.
    let denied: CommandResolution | undefined;
    let reason: MissReason = name === '' ? 'directory' : 'bare';
    let failed: MissReason | undefined;
    for (const spelled of spellings(name, env.PATH ?? '')) {
      const reached = reach(fs, cwd, spelled);
      if (reached.kind === 'file') {
        const file = { kind: 'file', path: reached.path, spelled, source: 'path' } as const;
        const verdict = this.verdict(reached, cwd, run);
        if (verdict === 'fit') return file;
        if (verdict === 'denied') {
          // After a directory bash's search keeps none.
          if (reason !== 'directory') denied ??= { ...file, denied: true };
          continue;
        }
        // dash's search by name starts at the first file with its bit, its `exec` at the first entry.
        if (!failed && !exec) {
          denied = undefined;
          reason = 'bare';
        }
        failed = verdict === 'EACCES' ? 'denied' : (failed ?? 'bare');
      } else if (reached.kind !== 'missing') reason = 'directory';
      else if (reached.path) {
        const program = this.program(programDirName(reached.path) ?? '');
        if (program) return { kind: 'registered', command: program, spelled };
      } else if (reached.code === 'ELOOP') reason = 'loop';
    }
    if (!failed) return denied ?? { kind: 'miss', reason };
    // A file it started and could not: execve's error, any EACCES of the search before an ENOENT.
    return { kind: 'miss', reason: denied || reason === 'directory' ? 'denied' : failed };
  }

  /** POSIX `PATH` search; `null` when `PATH` is unset or holds no such file. */
  resolvePath(
    name: string,
    cwd: string,
    env: Readonly<Record<string, string>>,
  ): CommandResolution | null {
    const path = env.PATH;
    if (path === undefined) return null;
    const fs = this.fileSystem();
    let denied: CommandResolution | null = null;
    for (const spelled of spellings(name, path)) {
      const reached = reach(fs, cwd, spelled);
      if (reached.kind === 'file') {
        const file = { kind: 'file', path: reached.path, spelled, source: 'path' } as const;
        if (this.verdict(reached, cwd) === 'fit') return file;
        denied ??= { ...file, denied: true };
      }
      if (name === 'bash' && reached.kind === 'missing' && programDirName(reached.path ?? ''))
        return { kind: 'registered', command: this.registered.get(name)!, spelled };
    }
    return denied;
  }

  /** Each ancestor's `node_modules/.bin` as a `PATH` entry after `PATH`'s, spelled absolute. */
  resolveBin(name: string, cwd: string, run = false): CommandResolution {
    if (name === '') return { kind: 'miss', reason: 'bare' };

    const fs = this.fileSystem();
    let denied: Extract<CommandResolution, { kind: 'file' }> | undefined;
    let past = false;
    let dir = normalizePath(cwd);
    for (;;) {
      const candidate = joinPath(dir, 'node_modules', '.bin', name);
      const stat = regularFile(fs, candidate);
      if (stat) {
        const file = { kind: 'file', path: candidate, spelled: candidate, source: 'bin' } as const;
        const verdict = this.verdict({ path: candidate, stat }, cwd, run);
        // Past one that does not start, a file without its bit is no answer, though it starts here.
        if (verdict === 'fit' && (!past || executable(stat)))
          return denied ? { ...file, passed: denied.path } : file;
        past = true;
        if (verdict === 'denied') denied ??= { ...file, denied: true };
      }
      if (dir === '/') return denied ?? { kind: 'miss', reason: 'bare' };
      dir = parentPath(dir);
    }
  }

  names(cwd: string, path?: string): readonly string[] {
    const names = new Set(this.registered.keys());
    const fs = this.fileSystem();
    const discover = (binDir: string) => {
      try {
        for (const entry of fs.readdirSync(binDir)) {
          const file =
            entry.isFile ||
            (entry.isSymbolicLink === true &&
              fs.statSyncOrNull(joinPath(binDir, entry.name))?.isFile === true);
          if (file) names.add(entry.name);
        }
      } catch (error) {
        const code = errorCode(error);
        if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
      }
    };
    if (path !== undefined) for (const dir of pathDirectories(path, cwd)) discover(dir);
    let dir = normalizePath(cwd);
    for (;;) {
      discover(joinPath(dir, 'node_modules', '.bin'));
      if (dir === '/') return [...names].sort();
      dir = parentPath(dir);
    }
  }

  /**
   * A name with `/`, walked as execve walks it; an absent program dir's program is this machine's.
   * `run`: execvp's start.
   */
  private resolveDirect(name: string, cwd: string, run = false): CommandResolution {
    const fs = this.fileSystem();
    const reached = reach(fs, cwd, name);
    if (reached.kind === 'file') {
      const verdict = this.verdict(reached, cwd, run);
      if (verdict === 'ENOENT') return { kind: 'miss', reason: 'missing-path' };
      if (verdict === 'EACCES') return { kind: 'miss', reason: 'denied' };
      const denied = verdict === 'denied';
      return { kind: 'file', path: reached.path, spelled: name, source: 'direct', denied };
    }
    if (reached.kind === 'dir') return { kind: 'miss', reason: 'directory' };
    if (reached.kind !== 'missing') throw new Error(`Unsupported VFS entry type: ${reached.path}`);
    if (reached.code === 'ENOTDIR') return { kind: 'miss', reason: 'not-directory' };
    if (reached.code === 'ELOOP') return { kind: 'miss', reason: 'loop' };
    const { path } = reached;
    const program = path && (this.registered.get(path) ?? this.program(programDirName(path) ?? ''));
    return program
      ? {
          kind: 'registered',
          command: program,
          ...(programDirName(path!) === 'bash' && { spelled: name }),
        }
      : { kind: 'miss', reason: 'missing-path' };
  }
}
