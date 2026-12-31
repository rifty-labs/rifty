/**
 * What running a file means on this machine, decided by the file as the kernel
 * decides it (`execve` + `execvp`'s ENOEXEC fallback): its `#!` line, or no
 * `#!` at all. One answer for a typed command and a `child_process` spawn.
 *
 * The machine has `node` (any absolute `…/node`; declared), `sh` at `/bin/sh`
 * and `/usr/bin/sh`, bash and env in the same dirs. Bash scripts require an execute bit.
 */

import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { FsSync } from '@riftydev/vfs';
import {
  isAbsolute,
  isNodeInterpreter,
  joinPath,
  normalizePath,
  parseInterpreterLine,
  splitEnvArguments,
} from '@riftydev/vfs/internal';
import { SHELL_RUN_PROGRAM_NAMES } from './command-names.ts';
import { programDirName, reach, spellings } from './program-dirs.ts';

export type ExecutableKind =
  | { readonly kind: 'bash' }
  | { readonly kind: 'node' }
  /**
   * `#!/bin/sh`, no `#!`, or an interpreter the kernel's buffer cuts (ENOEXEC → `sh file`);
   * `options`: `#!/bin/sh -e`, the interpreter and its one argument.
   */
  | { readonly kind: 'sh-script'; readonly options?: readonly [sh: string, argument: string] }
  /**
   * `#!/bin/bash [argument]`: direct. With `#!/usr/bin/env <program>` env searches `PATH`.
   * `-S` splits the line, its further words go before the file.
   */
  | {
      readonly kind: 'interpreter';
      readonly program: string;
      readonly words: readonly string[];
      readonly direct?: true;
    }
  /** An absolute interpreter this machine lacks: `execve` fails with ENOENT. */
  | { readonly kind: 'bad-interpreter'; readonly interpreter: string };

const BASH = new Set(['/bin/bash', '/usr/bin/bash']);
const SH = new Set(['/bin/sh', '/usr/bin/sh']);
const ENV = new Set(['/usr/bin/env', '/bin/env']);

function envRefusal(line: string, why: string): NotImplementedError {
  return new NotImplementedError(
    'shell.exec.env-interpreter',
    `interpreter line '#!${line}' ${why}`,
  );
}

/** env's argument on a `#!` line: a program name (spaces and all), or `-S` words. */
function envForm(argument: string | null, line: string): ExecutableKind {
  // `#!/usr/bin/env` alone, or an `=` (GNU env: an assignment): env runs the file itself again, without end.
  if (argument === null || (!argument.startsWith('-') && argument.includes('='))) {
    throw envRefusal(line, 'makes env run the file itself again');
  }
  if (!argument.startsWith('-')) return { kind: 'interpreter', program: argument, words: [] };
  const words = argument.startsWith('-S') ? splitEnvArguments(argument.slice(2)) : [];
  const [program, ...rest] = words;
  if (
    program === undefined ||
    program.startsWith('-') ||
    program.includes('=') ||
    words.some((word) => /["'\\$]/u.test(word))
  ) {
    throw envRefusal(
      line,
      "passes env options rifty's env lacks; it runs '-S <program> <words>' only",
    );
  }
  return { kind: 'interpreter', program, words: rest };
}

/** Classify a file's bytes; an interpreter form rifty cannot run is a named refusal. */
export function classifyExecutable(bytes: Uint8Array): ExecutableKind {
  const parsed = parseInterpreterLine(bytes);
  if (parsed === null) return { kind: 'sh-script' };
  const { interpreter, argument } = parsed;
  const line = argument === null ? interpreter : `${interpreter} ${argument}`;
  if (interpreter === '/usr/lib/rifty/bash' && argument === null) return { kind: 'bash' };
  if (BASH.has(interpreter))
    return {
      kind: 'interpreter',
      program: interpreter,
      words: argument === null ? [] : [argument],
      direct: true,
    };
  if (ENV.has(interpreter)) return envForm(argument, line);
  if (SH.has(interpreter) && argument !== null)
    return { kind: 'sh-script', options: [interpreter, argument] };
  if (SH.has(interpreter) || isNodeInterpreter(parsed)) {
    if (argument !== null) {
      throw new NotImplementedError(
        'shell.exec.interpreter-argument',
        `interpreter line '#!${line}' carries an argument rifty does not pass to its interpreter`,
      );
    }
    return SH.has(interpreter) ? { kind: 'sh-script' } : { kind: 'node' };
  }
  return { kind: 'bad-interpreter', interpreter };
}

/** A file admitted to start: `path` where open/execve reached it, `spelled` the pathname as written. */
export interface Admitted {
  readonly path: string;
  readonly spelled: string;
  /** The search's verdict: no execute bit, no start. */
  readonly denied?: boolean;
}

/** `sh <spelled> args…`: unchecked; sh parses the whole file before it runs any of it. */
function shScript(file: Admitted, bytes: Uint8Array, args: readonly string[]): FileStart {
  return { kind: 'sh', argv: [file.spelled, ...args], path: file.path, bytes };
}

/** `PATH` entries as absolute directories; an empty entry is the cwd (POSIX). */
export function pathDirectories(path: string, cwd: string): readonly string[] {
  return path
    .split(':')
    .map((entry) =>
      normalizePath(entry === '' ? cwd : isAbsolute(entry) ? entry : joinPath(cwd, entry)),
    );
}

export { isProgramDir, programDirName } from './program-dirs.ts';

/** `execvp`'s search path when the environment has no `PATH` (glibc `_CS_PATH`). */
export const DEFAULT_PATH = '/bin:/usr/bin';
/** Interpreter files one start may pass through (an `env` loop would never end). */
const MAX_INTERPRETERS = 8;

/** What `execve(spelled, [spelled, ...args])` starts on this machine. */
export type FileStart =
  | { readonly kind: 'denied' }
  | { readonly kind: 'bash'; readonly path: string; readonly argv: readonly string[] }
  /** `node <options> <argv>`, the file as written: node's own parse finds its script. */
  | {
      readonly kind: 'node';
      readonly options: readonly string[];
      readonly argv: readonly string[];
    }
  /** `execve` fails: the `#!` interpreter is absent (ENOENT) or no program (`denied`: EACCES). */
  | { readonly kind: 'no-interpreter'; readonly interpreter: string; readonly denied: boolean }
  /** env ran; its `execvp` found no `program` (127), or only a non-file (`denied`: EACCES, 126). */
  | { readonly kind: 'env-miss'; readonly program: string; readonly denied: boolean }
  /**
   * `sh <argv>`: this machine's sh runs the file `argv[0]`, read at `path` as `bytes`; not yet
   * checked (`checkShFile`, sh-file.ts), so exec lookup needs no sh of its own.
   */
  | {
      readonly kind: 'sh';
      readonly argv: readonly string[];
      readonly path: string;
      readonly bytes: Uint8Array;
    }
  /** `<name> <argv>`: the `#!` line gave sh words of its own. */
  | { readonly kind: 'sh-words'; readonly name: string; readonly argv: readonly string[] }
  /** env's `program` is a command of rifty's sh (`cat`, `ls` …), not a program file. */
  | {
      readonly kind: 'shell-command';
      readonly program: string;
      readonly argv: readonly string[];
    };

/**
 * What `execve` meets at `path`: a file, something else (a directory: EACCES, which
 * shadows a program dir's program of that name), or nothing.
 */
export function pathKind(fs: FsSync, path: string): 'file' | 'other' | 'absent' {
  try {
    return fs.statSync(path).isFile ? 'file' : 'other';
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP') return 'absent';
    throw error;
  }
}

/**
 * Start a file as `execve` does, its argv built here once as the kernel builds it for a `#!` file:
 * interpreter, its words, the pathname as written, the caller's arguments (Decision 167); only
 * `file.path` is opened. `#!/usr/bin/env <program>` searches the environment's `PATH` as env's
 * `execvp` does (past a file whose interpreter is absent), each candidate walked by `reach`.
 * A form rifty cannot run throws its named refusal.
 */
export function startFile(
  fs: FsSync,
  file: Admitted,
  args: readonly string[],
  at: { readonly cwd: string; readonly env: Readonly<Record<string, string>> },
  externalNpx: boolean,
  depth = 0,
): FileStart {
  const { path, spelled } = file;
  if (file.denied) return { kind: 'denied' };
  if (depth === MAX_INTERPRETERS) {
    throw new NotImplementedError(
      'shell.exec.interpreter-chain',
      `${path}: more than ${MAX_INTERPRETERS} '#!/usr/bin/env' interpreters in one start`,
    );
  }
  const bytes = fs.readFileBytesSync(path);
  const kind = classifyExecutable(bytes);
  switch (kind.kind) {
    case 'bash':
      return { kind: 'bash', path, argv: args };
    case 'node':
      return { kind: 'node', options: [], argv: [spelled, ...args] };
    case 'sh-script':
      if (kind.options) {
        const [name, argument] = kind.options;
        return { kind: 'sh-words', name, argv: [argument, spelled, ...args] };
      }
      return shScript(file, bytes, args);
    case 'bad-interpreter': {
      const denied = interpreterFault(fs, at.cwd, path) === 'EACCES';
      return { kind: 'no-interpreter', interpreter: kind.interpreter, denied };
    }
    case 'interpreter': {
      const { program, words } = kind;
      if (bashScript(kind) && !executable(fs.statSync(path))) return { kind: 'denied' };
      const argv = [...words, spelled, ...args];
      // This machine's program of that name (no file there).
      const machine = (name: string, path: string): FileStart | null => {
        if (name === 'bash') return { kind: 'bash', path, argv };
        if (name === 'node') return { kind: 'node', options: words, argv: [spelled, ...args] };
        if (name === 'sh') {
          if (words.length > 0) return { kind: 'sh-words', name, argv };
          return shScript(file, bytes, args);
        }
        if (externalNpx && name === 'npx') return null;
        if (SHELL_RUN_PROGRAM_NAMES.has(name))
          return { kind: 'shell-command', program: name, argv };
        return null;
      };
      // execvp in PATH order (a name with `/`: run as is, never searched): a file, or this
      // machine's program in a program dir; a non-file is EACCES, remembered while it goes on.
      let denied = false;
      for (const candidate of spellings(program, at.env.PATH ?? DEFAULT_PATH)) {
        const reached = reach(fs, at.cwd, candidate);
        if (reached.kind === 'file') {
          const next = { path: reached.path, spelled: candidate };
          const started = startFile(fs, next, argv, at, externalNpx, depth + 1);
          if (started.kind === 'denied' || (started.kind === 'no-interpreter' && started.denied))
            denied = true;
          else if (started.kind !== 'no-interpreter') return started;
        } else if (reached.kind !== 'missing') denied = true;
        else {
          const name = reached.path && programDirName(reached.path);
          const own = name ? machine(name, reached.path!) : null;
          if (own !== null) return own;
        }
      }
      if (kind.direct)
        return denied
          ? { kind: 'denied' }
          : { kind: 'no-interpreter', interpreter: program, denied: false };
      return { kind: 'env-miss', program, denied };
    }
  }
}

function bashScript(kind: ExecutableKind): boolean {
  return kind.kind === 'interpreter' && (kind.program === 'bash' || BASH.has(kind.program));
}

/** Every file is the process's own: the owner's bit answers (ADR-0596). */
export const executable = ({ mode = 0 }: { mode?: number }): boolean => (mode & 0o100) !== 0;

/**
 * Skip a non-executable bash script when another PATH entry might run; `broken`: also a file whose
 * `#!` interpreter is not this machine's.
 */
export function deniedBash(
  fs: FsSync,
  found: { path: string; stat?: { mode?: number } },
  broken = false,
): boolean {
  if (executable(found.stat ?? {})) return false;
  try {
    const kind = classifyExecutable(fs.readFileBytesSync(found.path));
    return bashScript(kind) || (broken && kind.kind === 'bad-interpreter');
  } catch (error) {
    if (error instanceof NotImplementedError) return false;
    throw error;
  }
}

/**
 * `execve`'s error at a `#!` interpreter this machine has no program for, walked from the cwd: a
 * directory or a file without its execute bit is EACCES, nothing there ENOENT, a script there its own
 * interpreter's. Any other executable file there would run.
 */
function interpreterError(
  fs: FsSync,
  cwd: string,
  interpreter: string,
  depth = 0,
): 'ENOENT' | 'EACCES' {
  const there = reach(fs, cwd, interpreter);
  if (there.kind === 'missing') return 'ENOENT';
  if (there.kind !== 'file' || !executable(there.stat ?? {})) return 'EACCES';
  // An endless chain starts nothing either (ELOOP).
  const own =
    depth < MAX_INTERPRETERS ? interpreterFault(fs, cwd, there.path, depth + 1) : 'ENOENT';
  if (own) return own;
  throw new NotImplementedError(
    'shell.exec.interpreter-file',
    `'#!${interpreter}': a file of the project as interpreter`,
  );
}

/**
 * Why `execve` cannot start the file at `path` (its `#!` interpreter), or `undefined`: it starts.
 * `execvp` (dash, env, xargs) searches on past it; bash stops there.
 */
export function interpreterFault(
  fs: FsSync,
  cwd: string,
  path: string,
  depth = 0,
): 'ENOENT' | 'EACCES' | undefined {
  let kind: ExecutableKind;
  try {
    kind = classifyExecutable(fs.readFileBytesSync(path));
  } catch (error) {
    // A form rifty refuses still has its interpreter: the search stops there.
    if (error instanceof NotImplementedError) return undefined;
    throw error;
  }
  if (kind.kind !== 'bad-interpreter') return undefined;
  // Without its own execute bit its interpreter is not reached: told as an absent one.
  if (!executable(fs.statSync(path))) return 'ENOENT';
  return interpreterError(fs, cwd, kind.interpreter, depth);
}

/** GNU env's report of a program it cannot run (a name with whitespace gets a hint). */
export function envMissMessage(program: string, denied = false, env = '/usr/bin/env'): string {
  const hint = /[ \t\n\v\f\r]/u.test(program)
    ? `${env}: use -[v]S to pass options in shebang lines\n`
    : '';
  const reason = denied ? 'Permission denied' : 'No such file or directory';
  return `${env}: ${quoteName(program)}: ${reason}\n${hint}`;
}

const C_ESCAPES: Readonly<Record<string, string>> = {
  '\x07': '\\a',
  '\b': '\\b',
  '\f': '\\f',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\v': '\\v',
  '\\': '\\\\',
  "'": "\\'",
};

/**
 * GNU `quote()` in the C locale: `'name'`, a control or non-ASCII byte as a C escape
 * (`\r`) or octal (`\303`). This machine's environment sets no locale.
 */
export function quoteName(name: string): string {
  let out = '';
  for (const byte of new TextEncoder().encode(name)) {
    const char = String.fromCharCode(byte);
    const named = C_ESCAPES[char];
    if (named !== undefined) out += named;
    else if (byte < 0x20 || byte >= 0x7f) out += `\\${byte.toString(8).padStart(3, '0')}`;
    else out += char;
  }
  return `'${out}'`;
}
