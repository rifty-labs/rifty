/**
 * Run a sh file as dash (ADR-0618): preflight first; each command's check
 * (script-commands.ts) judges its expanded words before its effect. No child:
 * a top-level `exec` ends the walk with a handoff to the caller (same process).
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { FsSync } from '@riftydev/vfs';
import { VfsError, syncMirror } from '@riftydev/vfs/internal';
import { linkView } from '@riftydev/vfs/internal';
import { dirOf } from './commands/dirname.ts';
import { DEFAULT_PATH, classifyExecutable } from './executable-file.ts';
import { exitStatus } from './exit-status.ts';
import { type Fds, NULL_FD, writerOf } from './fds.ts';
import { programDirName, reach } from './program-dirs.ts';
import { type Call, Runner, type RunnerHost } from './runner.ts';
import {
  DASH_BUILTINS,
  KEYWORDS,
  PROGRAMS,
  type Use,
  checkCommand,
  checkExecForm,
  checkRedirect,
  dashEcho,
  preflightScript,
  runSed,
  runTest,
} from './script-commands.ts';
import { Exit, State } from './shell-state.ts';
import type { Writer } from './types.ts';

export interface ScriptIo {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdout: Writer;
  readonly stderr: Writer;
  readonly fileSystem?: FsSync;
}

export type ScriptEnd =
  | { readonly kind: 'exit'; readonly code: number }
  /** `exec file argv…` in the script's shell: the caller replaces the process with what `exec` reached. */
  | {
      readonly kind: 'exec';
      /** What the program sees: a file's `$0` as execvp spelled it, a program's argv[0] as given. */
      readonly file: string;
      /** Where open/execve reached it (a file, or this machine's `node`/`sh`): it runs, no lookup again. */
      readonly target: string;
      readonly argv: readonly string[];
      readonly cwd: string;
      readonly env: Readonly<Record<string, string>>;
    };

/** dash's special builtins: their assignments stay in the shell. */
const SPECIAL = new Set([':', 'exec', 'exit', 'export']);
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

class Exec {
  constructor(readonly end: Extract<ScriptEnd, { kind: 'exec' }>) {}
}

/** `sh path args…`: run the file at `path` (relative to `io.cwd`) with `$0 = path`. */
export async function runScriptFile(
  path: string,
  args: readonly string[],
  io: ScriptIo,
): Promise<ScriptEnd> {
  const fs = linkView(io.fileSystem ?? syncMirror());
  const reached = reach(fs, io.cwd, path);
  if (reached.kind !== 'file')
    throw new VfsError(reached.kind === 'missing' ? reached.code : 'EISDIR', path);
  const source = decoder.decode(fs.readFileBytesSync(reached.path));
  const program = preflightScript(source, path);
  // dash keeps an inherited PWD naming the cwd, else sets the physical one; exported either way.
  const physical = fs.realpathSync(io.cwd);
  const inherited = io.env.PWD;
  const pwd =
    inherited?.startsWith('/') && safeRealpath(fs, inherited) === physical ? inherited : physical;
  const state = new State(
    new Map([...Object.entries(io.env), ['PWD', pwd]]),
    new Set([...Object.keys(io.env), 'PWD']),
    pwd,
    args,
  );
  // No fd 0: the process's own, which the script never reads.
  const fds: Fds = new Map([
    [1, { writer: io.stdout }],
    [2, { writer: io.stderr }],
  ]);
  const host = new FileHost(fs, path, source);
  const runner = new Runner(host, fds);
  try {
    await runner.list(program, state, fds, true);
    return { kind: 'exit', code: state.status };
  } catch (error) {
    if (error instanceof Exit) return { kind: 'exit', code: error.code };
    if (error instanceof Exec) return error.end;
    throw error;
  }
}

function safeRealpath(fs: FsSync, path: string): string | undefined {
  try {
    return fs.realpathSync(path);
  } catch (error) {
    if (error instanceof VfsError) return undefined;
    throw error;
  }
}

type Found =
  | { readonly kind: 'builtin' }
  /** A file, or a program of rifty's machine: `file` where it was reached, `path` as dash spells it. */
  | { readonly kind: 'file'; readonly path: string; readonly file: string }
  | {
      readonly kind: 'program';
      readonly name: string;
      readonly path: string;
      readonly file: string;
    }
  /** Nothing to run (127), or only a non-file (126 for `./dir` and `exec`; 127 on `PATH`). */
  | { readonly kind: 'missing'; readonly reason: string; readonly status: number };

class FileHost implements RunnerHost {
  readonly dialect = 'file';
  readonly checkRedirect = checkRedirect;
  constructor(
    readonly fs: FsSync,
    readonly name: string,
    readonly source: string,
  ) {}

  special(name: string): boolean {
    return SPECIAL.has(name);
  }

  check(name: string, args: readonly string[], use: Use): void {
    checkCommand(name, args, use, true);
  }

  /** A checked command: a builtin, or a `/bin` program found on `PATH` and run here. */
  async run({ name, args, state, fds, env, search, report }: Call): Promise<number> {
    const stdout = writerOf(fds, 1);
    switch (name) {
      case ':':
      case 'true':
        return 0;
      case 'false':
        return 1;
      case 'echo':
        stdout.write(dashEcho(args));
        return 0;
      case 'test':
      case '[':
        return runTest(name, args, this.fs, state.cwd);
      case 'exit': {
        const status = exitStatus(args, state.status);
        if (typeof status === 'number') throw new Exit(status);
        report(`exit: Illegal number: ${status.illegal}`);
        throw new Exit(2);
      }
      case 'export':
        for (const arg of args) {
          const equals = arg.indexOf('=');
          const key = equals < 0 ? arg : arg.slice(0, equals);
          if (equals >= 0) state.vars.set(key, arg.slice(equals + 1));
          state.exported.add(key);
        }
        return 0;
      case 'command': {
        const found = this.lookup(args[1]!, state.cwd, search);
        if (found.kind === 'missing') return 127;
        stdout.write(`${found.kind === 'builtin' ? args[1] : found.path}\n`);
        return 0;
      }
      case 'exec': {
        if (args.length === 0) return 0;
        const [file, ...argv] = args as [string, ...string[]];
        // execvp: a program on `PATH`, never a builtin; a file whose interpreter is missing is not found.
        const target = this.lookup(file, state.cwd, search, true);
        if (target.kind === 'missing' || target.kind === 'builtin') {
          report(`exec: ${file}: ${target.kind === 'missing' ? target.reason : 'not found'}`);
          throw new Exit(target.kind === 'missing' ? target.status : 127);
        }
        if (target.kind === 'program') {
          if (target.name !== 'node' && target.name !== 'sh')
            throw new NotImplementedError(
              'shell.script.exec',
              `exec ${file}: rifty's process becomes node or a sh file only`,
            );
          checkExecForm(target.name, argv, args);
        }
        throw new Exec({
          kind: 'exec',
          // A file as execvp spelled it (a sh file's `$0`); a program by the name given (its argv[0]).
          file: target.kind === 'file' ? target.path : file,
          target: target.file,
          argv,
          cwd: state.cwd,
          env,
        });
      }
    }
    const found = this.lookup(name, state.cwd, search);
    if (found.kind === 'missing') {
      report(`${name}: ${found.reason}`);
      return found.status;
    }
    if (found.kind !== 'program')
      throw new NotImplementedError(
        'shell.script.external-command',
        `${name}: ${found.kind === 'file' ? found.path : name} would run as a child of the script`,
      );
    if (name === 'sed') return runSed(args, (fds.get(0) ?? NULL_FD).reader!, stdout);
    stdout.write(name === 'uname' ? 'Linux\n' : `${dirOf(args[0]!)}\n`);
    return 0;
  }

  /** dash's search: builtins and reserved words (not for `exec`), then `PATH` in order, each entry as written. */
  private lookup(name: string, cwd: string, search: string | undefined, execvp = false): Found {
    if (!execvp && (DASH_BUILTINS.has(name) || KEYWORDS.has(name))) return { kind: 'builtin' };
    if (name.includes('/')) return this.at(name, cwd, execvp) ?? MISSING;
    // A non-file or a link loop on `PATH` is passed over; the last one is the error (dash's `e`).
    let error: Found = MISSING;
    for (const entry of (search ?? DEFAULT_PATH).split(':')) {
      const found = this.at(entry === '' ? name : `${entry}/${name}`, cwd, execvp);
      if (found?.kind === 'missing') error = found;
      else if (found) return found;
    }
    // `exec` of a non-file (execvp's EACCES) is 126, a command 127.
    return error.kind === 'missing' && !execvp ? { ...error, status: 127 } : error;
  }

  /** What `spelled` reaches, walked as open/execve walk it (program-dirs.ts); `undefined`: nothing. */
  private at(spelled: string, cwd: string, execvp: boolean): Found | undefined {
    const reached = reach(this.fs, cwd, spelled);
    if (reached.kind === 'missing') {
      if (reached.code === 'ELOOP')
        return { kind: 'missing', reason: 'Too many levels of symbolic links', status: 127 };
      const name = reached.path && programDirName(reached.path);
      return name && PROGRAMS.has(name)
        ? { kind: 'program', name, path: spelled, file: reached.path! }
        : undefined;
    }
    if (reached.kind !== 'file')
      return { kind: 'missing', reason: 'Permission denied', status: 126 };
    // execvp finds no file whose interpreter is missing.
    return execvp &&
      classifyExecutable(this.fs.readFileBytesSync(reached.path)).kind === 'bad-interpreter'
      ? undefined
      : { kind: 'file', path: spelled, file: reached.path };
  }
}

const MISSING: Found = { kind: 'missing', reason: 'not found', status: 127 };
