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
 * hit; the executable bit is carried, not enforced (ADR-0596).
 */

import type { FsSync } from '@riftydev/vfs';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import {
  CORE_COMMAND_NAMES,
  DASH_BUILTIN_NAMES,
  SHELL_RUN_PROGRAM_NAMES,
} from './command-names.ts';
import {
  DEFAULT_PATH,
  deniedBash,
  executable,
  lacksInterpreter,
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
    }
  | {
      readonly kind: 'miss';
      readonly reason: MissReason;
    };
export type MissReason = 'bare' | 'missing-path' | 'not-directory' | 'directory' | 'loop';

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

function parentPath(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash <= 0 ? '/' : path.slice(0, slash);
}

/** A regular file is at `path` (absent or a non-file: `false`). */
function regularFile(fs: FsSync, path: string): boolean {
  try {
    return fs.statSync(path).isFile;
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

export class CommandResolver {
  constructor(
    private readonly registered: ReadonlyMap<string, ShellCommand>,
    private readonly fileSystem: () => FsSync,
    /** `/bin/sh`'s search (dash `execvp`): `PATH` only, past a file whose interpreter is absent. */
    private readonly binSh = false,
    /** A bash process: stops at the first executable file, though its interpreter is absent. */
    private readonly bash = false,
  ) {}

  resolve(
    name: string,
    cwd: string,
    env: Readonly<Record<string, string>> = {},
    /** `exec`: programs only; `standard`: `command -p`, no upward `.bin`; `bash`: `command -v`'s (`locate`). */
    {
      exec = false,
      standard = false,
      bash,
    }: { exec?: boolean; standard?: boolean; bash?: boolean } = {},
  ): CommandResolution {
    if (bash !== undefined) return this.locate(name, cwd, env, { bash, standard });
    if (this.binSh) return this.resolveBinSh(name, cwd, env, exec);
    // bash is a file on PATH: a project's own may come first, and `$BASH` is the one found.
    const command = name === 'bash' ? undefined : this.registered.get(name);
    if (command) return { kind: 'registered', command };

    if (name.includes('/')) return this.resolveDirect(name, cwd);
    const found = this.resolvePath(name, cwd, env);
    if (found !== null) return found;
    return standard ? { kind: 'miss', reason: 'bare' } : this.resolveBin(name, cwd);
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
  ): CommandResolution {
    const builtin = !exec && DASH_BUILTIN_NAMES.has(name) ? this.registered.get(name) : undefined;
    if (builtin) return { kind: 'registered', command: builtin };
    return this.resolveProgram(name, cwd, env);
  }

  /** `execvp`'s search: a file or this machine's program on `PATH`; no builtin, no upward `.bin`. */
  resolveProgram(
    name: string,
    cwd: string,
    env: Readonly<Record<string, string>>,
  ): CommandResolution {
    if (name.includes('/')) return this.resolveDirect(name, cwd);
    const fs = this.fileSystem();
    // What stands there without running: the search goes on, the last one is the error.
    let denied: CommandResolution | undefined;
    let reason: MissReason = name === '' ? 'directory' : 'bare';
    for (const spelled of spellings(name, env.PATH ?? '')) {
      const reached = reach(fs, cwd, spelled);
      if (reached.kind === 'file') {
        if (deniedBash(fs, reached))
          denied ??= { kind: 'file', path: reached.path, spelled, source: 'path', denied: true };
        else if (
          (this.bash && executable(reached.stat ?? {})) ||
          !lacksInterpreter(fs, reached.path)
        )
          return { kind: 'file', path: reached.path, spelled, source: 'path' };
      } else if (reached.kind !== 'missing') reason = 'directory';
      else if (reached.path) {
        const program = this.program(programDirName(reached.path) ?? '');
        if (program) return { kind: 'registered', command: program, spelled };
      } else if (reached.code === 'ELOOP') reason = 'loop';
    }
    return denied ?? { kind: 'miss', reason };
  }

  /**
   * What `which` and `command -v` name: by the file's mode, not whether it starts — the first regular
   * file on `PATH` with its execute bit (debianutils `which`, dash), a bash's `command -v` else the
   * first file, unless a directory of the name comes before it; the terminal's upward `.bin` after
   * `PATH`, not for `command -p` (`standard`). A name with `/`: that file by the same bit, to dash's
   * `command -v` whatever its mode. From a file whose mode is not kept (`FsStat.modeKept`) on: what a
   * start finds; where that is on `PATH` nothing or a bash script without its bit, bash's `command -v` the first
   * file before it, if no directory of the name came first. `bash`: `command -v`'s, whether its shell
   * is a bash; `which`: absent.
   */
  locate(
    name: string,
    cwd: string,
    env: Readonly<Record<string, string>>,
    /** `program`: `which` run as a program (`/bin/sh`'s registry, dash's default `PATH`). */
    {
      bash,
      program = false,
      standard = false,
    }: { bash?: boolean; program?: boolean; standard?: boolean } = {},
  ): CommandResolution {
    const dash = program || this.binSh;
    // A program knows no builtin (`/usr/bin/which cd`: 1), `/bin/sh` only its own; bash is a file.
    const skip = program || name === 'bash' || (dash && !DASH_BUILTIN_NAMES.has(name));
    const own = skip ? undefined : this.registered.get(name);
    if (own) return { kind: 'registered', command: own };
    const fs = this.fileSystem();
    const miss = { kind: 'miss', reason: 'bare' } as const;
    // A bash process among `/bin/sh`'s (`bash -c`) is bash; a nameless `binSh` shell is dash.
    const lax = bash && (!this.binSh || this.bash);
    if (name.includes('/')) {
      const direct = this.resolveDirect(name, cwd);
      if (direct.kind !== 'file') return direct;
      const stat = fs.statSync(direct.path);
      if (stat.modeKept === false) return direct;
      const named = (bash !== undefined && !lax) || executable(stat);
      return named ? { ...direct, denied: false } : miss; // `denied` is a start's error
    }
    let first: CommandResolution | undefined;
    const found = (
      path: string,
      spelled: string,
      source: 'path' | 'bin',
      stat: { mode?: number },
    ) => {
      const file = { kind: 'file', path, spelled, source } as const;
      if (executable(stat)) return file;
      first ??= file;
      return undefined;
    };
    const path = program ? (env.PATH ?? DEFAULT_PATH) : env.PATH;
    if (path !== undefined || dash)
      for (const [at, spelled] of spellings(name, path ?? '').entries()) {
        const reached = reach(fs, cwd, spelled);
        if (reached.kind === 'file') {
          if (reached.stat?.modeKept === false) {
            const rest = { ...env, PATH: (path ?? '').split(':').slice(at).join(':') };
            const started = program
              ? this.resolveProgram(name, cwd, rest)
              : this.resolve(name, cwd, rest, { standard });
            const fails = started.kind === 'miss' || (started.kind === 'file' && started.denied);
            return fails && lax && first?.kind === 'file' ? first : started;
          }
          const file = found(reached.path, spelled, 'path', reached.stat ?? {});
          if (file) return file;
        } else if (reached.kind === 'dir') first ??= miss;
        else if (reached.kind === 'missing' && reached.path) {
          const dir = programDirName(reached.path) ?? '';
          const program =
            name === 'bash' && !dash
              ? dir === 'bash' && this.registered.get(name)
              : this.program(dir);
          if (program) return { kind: 'registered', command: program, spelled };
        }
      }
    for (let dir = normalizePath(cwd); !dash && !standard && name !== ''; dir = parentPath(dir)) {
      const candidate = joinPath(dir, 'node_modules', '.bin', name);
      const stat = fs.statSyncOrNull(candidate);
      if (stat?.isFile && stat.modeKept === false) return this.resolveBin(name, dir);
      const file = stat?.isFile ? found(candidate, candidate, 'bin', stat) : undefined;
      if (file) return file;
      if (stat?.isDirectory) first ??= miss;
      if (dir === '/') break;
    }
    return (lax && first) || miss;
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
        if (!deniedBash(fs, reached)) return file;
        denied ??= { ...file, denied: true };
      }
      if (name === 'bash' && reached.kind === 'missing' && programDirName(reached.path ?? ''))
        return { kind: 'registered', command: this.registered.get(name)!, spelled };
    }
    return denied;
  }

  resolveBin(name: string, cwd: string): CommandResolution {
    if (name === '') return { kind: 'miss', reason: 'bare' };

    const fs = this.fileSystem();
    let dir = normalizePath(cwd);
    for (;;) {
      const candidate = joinPath(dir, 'node_modules', '.bin', name);
      if (regularFile(fs, candidate))
        return { kind: 'file', path: candidate, spelled: candidate, source: 'bin' };
      if (dir === '/') return { kind: 'miss', reason: 'bare' };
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

  /** A name with `/`, walked as execve walks it; an absent program dir's program is this machine's. */
  private resolveDirect(name: string, cwd: string): CommandResolution {
    const fs = this.fileSystem();
    const reached = reach(fs, cwd, name);
    if (reached.kind === 'file') {
      const denied = deniedBash(fs, reached);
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
