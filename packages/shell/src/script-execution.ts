/**
 * Run a sh file as Linux `/bin/sh` (dash) does (ADR-0618). The whole file is
 * parsed and preflighted before its first effect; words expand when their
 * command is selected, and the command's check (script-commands.ts) judges
 * the expanded words before its effect. The script starts no child: `exec` in
 * its own shell ends the walk with a handoff the caller performs (the same
 * process, its stdin untouched, becomes the program).
 */
import { NotImplementedError } from '@riftydev/io';
import {
  type FsSync,
  VfsError,
  isAbsolute,
  joinPath,
  normalizePath,
  syncMirror,
} from '@riftydev/vfs';
import { linkView } from '@riftydev/vfs/internal';
import { SHELL_RUN_PROGRAM_NAMES } from './command-names.ts';
import {
  DEFAULT_PATH,
  classifyExecutable,
  isProgramDir,
  pathDirectories,
  pathKind,
} from './executable-file.ts';
import {
  ASSIGNMENT,
  COMMANDS,
  DASH_BUILTINS,
  GLOB,
  type Use,
  checkCommand,
  checkExecTarget,
  checkRedirect,
  dashEcho,
  dirname,
  preflightScript,
  runSed,
  runTest,
} from './script-commands.ts';
import type { Command, Program, Word } from './script-syntax.ts';
import type { StdinReader, Writer } from './types.ts';

export interface ScriptIo {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdout: Writer;
  readonly stderr: Writer;
  readonly fileSystem?: FsSync;
  /** Programs the runtime provides by name in a program dir (`node`): what `exec` can become. */
  readonly programs: readonly string[];
}

export type ScriptEnd =
  | { readonly kind: 'exit'; readonly code: number }
  /** `exec file argv…` in the script's shell: the caller replaces the process with `file` (as found on `PATH`). */
  | {
      readonly kind: 'exec';
      readonly file: string;
      readonly argv: readonly string[];
      readonly cwd: string;
      readonly env: Readonly<Record<string, string>>;
    };

/** dash's special builtins: their assignments stay in the shell. */
const SPECIAL = new Set([':', 'exec', 'exit', 'export']);
const NAME = /^[a-zA-Z_]\w*$/u;
const decoder = new TextDecoder();
const encoder = new TextEncoder();
const NULL: Writer = { write() {} };
const EMPTY: StdinReader = { read: async () => null };

/** `exit`, or a fatal special-builtin error: the (sub)shell ends. */
class Exit {
  constructor(readonly code: number) {}
}
class Exec {
  constructor(readonly end: Extract<ScriptEnd, { kind: 'exec' }>) {}
}

interface State {
  vars: Map<string, string>;
  exported: Set<string>;
  cwd: string;
  status: number;
  readonly params: readonly string[];
}
/** A command's descriptors; no `stdin`: the process's own, which the script never reads. */
interface Fds {
  readonly stdin?: StdinReader;
  readonly stdout: Writer;
  readonly stderr: Writer;
}

const clone = (state: State): State => ({
  ...state,
  vars: new Map(state.vars),
  exported: new Set(state.exported),
});

/** `sh path args…`: run the file at `path` (relative to `io.cwd`) with `$0 = path`. */
export async function runScriptFile(
  path: string,
  args: readonly string[],
  io: ScriptIo,
): Promise<ScriptEnd> {
  const fs = linkView(io.fileSystem ?? syncMirror());
  const absolute = normalizePath(isAbsolute(path) ? path : joinPath(io.cwd, path));
  const source = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
    fs.readFileBytesSync(absolute),
  );
  const program = preflightScript(source, path);
  // dash keeps an inherited PWD naming the cwd, else sets the physical one; exported either way.
  const physical = fs.realpathSync(io.cwd);
  const inherited = io.env.PWD;
  const pwd =
    inherited?.startsWith('/') && safeRealpath(fs, inherited) === physical ? inherited : physical;
  const state: State = {
    vars: new Map([...Object.entries(io.env), ['PWD', pwd]]),
    exported: new Set([...Object.keys(io.env), 'PWD']),
    cwd: pwd,
    status: 0,
    params: args,
  };
  const fds: Fds = { stdout: io.stdout, stderr: io.stderr };
  const runner = new Runner(io, fs, path, source, fds);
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
  /** A file, the runtime's program (`machine`), or a `/bin` program rifty runs in this process (`command`). */
  | { readonly kind: 'file' | 'machine' | 'command'; readonly path: string }
  /** Nothing to run (127), or only a non-file (`./dir`: 126; on `PATH`: reported, 127). */
  | { readonly kind: 'missing'; readonly denied: boolean; readonly status: number };

class Runner {
  constructor(
    private readonly io: ScriptIo,
    private readonly fs: FsSync,
    private readonly name: string,
    private readonly source: string,
    /** The process's own descriptors: the only ones an `exec`ed program takes. */
    private readonly root: Fds,
  ) {}

  private line(at: number): number {
    return this.source.slice(0, at).split('\n').length;
  }
  private report(fds: Fds, at: number, message: string): void {
    fds.stderr.write(`${this.name}: ${this.line(at)}: ${message}\n`);
  }

  async list(program: Program, state: State, fds: Fds, main: boolean): Promise<void> {
    for (const { join, stages } of program) {
      if ((join === '&&' && state.status !== 0) || (join === '||' && state.status === 0)) continue;
      if (stages.length === 1) await this.command(stages[0]!, state, fds, main);
      else await this.pipeline(stages, state, fds);
    }
  }

  /** Stages run at once, each a subshell, joined by byte pipes; the last one's status. */
  private async pipeline(stages: readonly Command[], state: State, fds: Fds): Promise<void> {
    let stdin = fds.stdin;
    const runs: Promise<number>[] = [];
    for (const [index, stage] of stages.entries()) {
      const last = index === stages.length - 1;
      const link = last ? undefined : pipe();
      const stageFds = { stdin, stdout: link?.writer ?? fds.stdout, stderr: fds.stderr };
      runs.push(
        this.subshell((own) => this.command(stage, own, stageFds, false), state).finally(() =>
          link?.close(),
        ),
      );
      stdin = link?.reader;
    }
    const statuses = await Promise.all(runs);
    state.status = statuses.at(-1)!;
  }

  private async subshell(run: (state: State) => Promise<void>, state: State): Promise<number> {
    const own = clone(state);
    try {
      await run(own);
      return own.status;
    } catch (error) {
      if (error instanceof Exit) return error.code;
      throw error;
    }
  }

  private async command(command: Command, state: State, fds: Fds, main: boolean): Promise<void> {
    if (command.kind === 'simple') return this.simple(command, state, fds, main);
    // A compound's redirects apply to all of it, its words too.
    const own = await this.redirect(command.redirects, state, fds);
    if (command.kind === 'subshell') {
      state.status = await this.subshell((s) => this.list(command.body, s, own, false), state);
    } else if (command.kind === 'if') {
      for (const branch of command.branches) {
        await this.list(branch.condition, state, own, main);
        if (state.status === 0) return this.list(branch.body, state, own, main);
      }
      if (command.otherwise.length === 0) state.status = 0;
      else await this.list(command.otherwise, state, own, main);
    } else {
      const subject = (await this.expand(command.subject, state, own, false)).join('');
      for (const arm of command.arms) {
        for (const pattern of arm.patterns) {
          if (new RegExp(await this.pattern(pattern, state, own), 'su').test(subject)) {
            if (arm.body.length === 0) state.status = 0;
            return this.list(arm.body, state, own, main);
          }
        }
      }
      state.status = 0;
    }
  }

  private async simple(
    command: Extract<Command, { kind: 'simple' }>,
    state: State,
    fds: Fds,
    main: boolean,
  ): Promise<void> {
    const track = { status: 0 };
    const fields: string[] = [];
    // dash's `export` takes its `name=value` operands as assignments: not split.
    let declaration = false;
    for (const [index, word] of command.words.entries()) {
      const split = !(declaration && ASSIGNMENT.test(word.raw));
      const expanded = await this.expand(word, state, fds, split, track);
      if (index === 0) declaration = expanded.length === 1 && expanded[0] === 'export';
      fields.push(...expanded);
    }
    // Each assignment sees the ones before it.
    const scope: State = { ...state, vars: new Map(state.vars) };
    const assignments: [string, string][] = [];
    for (const word of command.assignments) {
      const equals = word.raw.indexOf('=');
      const value = (await this.expand(word, scope, fds, false, track)).join('');
      const pair: [string, string] = [
        word.raw.slice(0, equals),
        value.slice(value.indexOf('=') + 1),
      ];
      scope.vars.set(...pair);
      assignments.push(pair);
    }
    const at = command.words[0]?.at ?? command.assignments[0]?.at ?? 0;
    if (fields.length === 0) {
      for (const [name, value] of assignments) state.vars.set(name, value);
      await this.redirect(command.redirects, state, fds);
      state.status = track.status;
      return;
    }
    const [name, ...args] = fields as [string, ...string[]];
    const own = command.redirects.length > 0;
    const use: Use = {
      top: main,
      piped: fds.stdin !== undefined || command.redirects.some((r) => r.op === '<'),
      redirected: own || fds !== this.root,
      own,
    };
    checkCommand(name, args, false, use, true);
    if (SPECIAL.has(name)) for (const [key, value] of assignments) state.vars.set(key, value);
    const redirected = await this.redirect(command.redirects, state, fds);
    // The command's environment and search path carry its assignments, a special builtin's too.
    const env = this.env(state, assignments);
    const search = scope.vars.get('PATH');
    state.status = await this.run(name, args, state, redirected, env, at, search);
  }

  private env(state: State, extra: readonly [string, string][]): Record<string, string> {
    const env: Record<string, string> = {};
    for (const name of state.exported) {
      const value = state.vars.get(name);
      if (value !== undefined) env[name] = value;
    }
    for (const [name, value] of extra) env[name] = value;
    return env;
  }

  /** A checked command: a builtin, or a `/bin` program found on `PATH` and run here. */
  private async run(
    name: string,
    args: readonly string[],
    state: State,
    fds: Fds,
    env: Record<string, string>,
    at: number,
    search: string | undefined,
  ): Promise<number> {
    switch (name) {
      case ':':
      case 'true':
        return 0;
      case 'false':
        return 1;
      case 'echo':
        fds.stdout.write(dashEcho(args));
        return 0;
      case 'test':
      case '[':
        return runTest(name, args, this.fs, state.cwd, (m) => this.report(fds, at, m));
      case 'exit':
        throw new Exit(Number(args[0] ?? state.status) & 255);
      case 'export':
        for (const arg of args) {
          const equals = arg.indexOf('=');
          const key = equals < 0 ? arg : arg.slice(0, equals);
          if (equals >= 0) state.vars.set(key, arg.slice(equals + 1));
          state.exported.add(key);
        }
        return 0;
      case 'command': {
        const found = this.lookup(args[1]!, state, search);
        if (found.kind === 'missing') return 127;
        fds.stdout.write(`${found.kind === 'builtin' ? args[1] : found.path}\n`);
        return 0;
      }
      case 'exec': {
        if (args.length === 0) return 0;
        const [file, ...argv] = args as [string, ...string[]];
        // execvp: a program on `PATH`, never a builtin; a file whose interpreter is missing is not found.
        const target = this.lookup(file, state, search, true);
        if (target.kind === 'missing') {
          const reason = target.denied ? 'Permission denied' : 'not found';
          this.report(fds, at, `exec: ${file}: ${reason}`);
          throw new Exit(target.status);
        }
        if (target.kind !== 'builtin') checkExecTarget(target.path);
        // A file as execvp found it (a sh file's `$0`); the runtime's program by the name given (its argv[0]).
        const found = target.kind === 'file' ? target.path : file;
        throw new Exec({ kind: 'exec', file: found, argv, cwd: state.cwd, env });
      }
    }
    const found = this.lookup(name, state, search);
    if (found.kind === 'missing') {
      this.report(fds, at, `${name}: ${found.denied ? 'Permission denied' : 'not found'}`);
      return found.status;
    }
    if (found.kind !== 'command')
      throw new NotImplementedError(
        'shell.script.external-command',
        `${name}: ${found.kind === 'file' ? found.path : name} would run as a child of the script`,
      );
    if (name === 'sed') return runSed(args, fds.stdin ?? EMPTY, fds.stdout);
    fds.stdout.write(name === 'uname' ? 'Linux\n' : `${dirname(args[0]!)}\n`);
    return 0;
  }

  /** dash's search: builtins (not for `exec`), then `PATH` in order (a file, or a program in a program dir). */
  private lookup(name: string, state: State, search = state.vars.get('PATH'), execvp = false): Found {
    if (!execvp && DASH_BUILTINS.has(name)) return { kind: 'builtin' };
    const own = (dir: string, base: string): Found | undefined => {
      const path = `${dir === '/' ? '' : dir}/${base}`;
      if (this.io.programs.includes(base) || base === 'sh') return { kind: 'machine', path };
      if (Object.hasOwn(COMMANDS, base) || SHELL_RUN_PROGRAM_NAMES.has(base))
        return { kind: 'command', path };
    };
    const runnable = (path: string): boolean =>
      !execvp || classifyExecutable(this.fs.readFileBytesSync(path)).kind !== 'bad-interpreter';
    if (name.includes('/')) {
      const path = normalizePath(isAbsolute(name) ? name : joinPath(state.cwd, name));
      const kind = pathKind(this.fs, path);
      if (kind === 'file' && runnable(path)) return { kind: 'file', path: name };
      if (kind === 'other') return { kind: 'missing', denied: true, status: 126 };
      const slash = path.lastIndexOf('/');
      const dir = path.slice(0, slash) || '/';
      const base = path.slice(slash + 1);
      const program = kind === 'absent' && isProgramDir(dir, base) ? own(dir, base) : undefined;
      return program ?? { kind: 'missing', denied: false, status: 127 };
    }
    let denied = false;
    for (const dir of pathDirectories(search ?? DEFAULT_PATH, state.cwd)) {
      const path = joinPath(dir, name);
      const kind = pathKind(this.fs, path);
      if (kind === 'file') {
        if (runnable(path)) return { kind: 'file', path };
      } else if (kind === 'other') denied = true;
      else if (isProgramDir(dir, name)) {
        const found = own(dir, name);
        if (found) return found;
      }
    }
    return { kind: 'missing', denied, status: 127 };
  }

  /** Apply checked redirects in order: `/dev/null`, `>&1`, `>&2`. */
  private async redirect(
    redirects: Extract<Command, { kind: 'simple' }>['redirects'],
    state: State,
    fds: Fds,
  ): Promise<Fds> {
    let own: Fds = fds;
    for (const { op, fd, target } of redirects) {
      const word = (await this.expand(target, state, fds, false)).join('');
      checkRedirect(op, fd, word);
      if (op === '<') own = { ...own, stdin: EMPTY };
      else if (op !== '>&') own = fd === 2 ? { ...own, stderr: NULL } : { ...own, stdout: NULL };
      else {
        const writer = word === '1' ? own.stdout : own.stderr;
        own = fd === 1 ? { ...own, stdout: writer } : { ...own, stderr: writer };
      }
    }
    return own;
  }

  /** A word's fields: quoted text stays whole, unquoted expansions split on IFS whitespace. */
  private async expand(
    word: Word,
    state: State,
    fds: Fds,
    split: boolean,
    track?: { status: number },
  ): Promise<string[]> {
    const fields: string[] = [];
    let current = '';
    let kept = false;
    const end = (): void => {
      if (current !== '' || kept) fields.push(current);
      current = '';
      kept = false;
    };
    const unquoted = (text: string): void => {
      if (!split) {
        current += text;
        return;
      }
      const ifs = state.vars.get('IFS');
      if (ifs !== undefined && ifs !== ' \t\n')
        throw new NotImplementedError('shell.script.ifs', JSON.stringify(ifs));
      if (GLOB.test(text)) throw new NotImplementedError('shell.script.pathname', word.raw);
      for (const c of text) {
        if (c === ' ' || c === '\t' || c === '\n') {
          if (current !== '' || kept) end();
        } else current += c;
      }
    };
    for (const part of word.parts) {
      if (part.kind === 'literal') {
        current += part.text;
        kept ||= part.quoted;
        continue;
      }
      if (part.kind === 'parameter' && part.name === '@') {
        for (const [index, param] of state.params.entries()) {
          if (index > 0) {
            if (!split) current += ' ';
            else if (part.quoted) {
              kept = true;
              end();
            } else unquoted(' ');
          }
          if (part.quoted) {
            current += param;
            kept = true;
          } else unquoted(param);
        }
        continue;
      }
      const value =
        part.kind === 'parameter'
          ? this.parameter(part.name, state)
          : await this.substitute(part.body, state, fds, track);
      if (part.quoted) {
        current += value;
        kept = true;
      } else unquoted(value);
    }
    end();
    return fields;
  }

  private parameter(name: string, state: State): string {
    if (name === '?') return String(state.status);
    if (name === '#') return String(state.params.length);
    if (name === '0') return this.name;
    if (/^\d+$/u.test(name)) return state.params[Number(name) - 1] ?? '';
    return state.vars.get(name) ?? '';
  }

  private async substitute(
    body: Program,
    state: State,
    fds: Fds,
    track?: { status: number },
  ): Promise<string> {
    const chunks: Uint8Array[] = [];
    const stdout = {
      write: (chunk: string | Uint8Array) =>
        void chunks.push(typeof chunk === 'string' ? encoder.encode(chunk) : new Uint8Array(chunk)),
    };
    const code = await this.subshell(
      (own) => this.list(body, own, { ...fds, stdout }, false),
      state,
    );
    if (track) track.status = code;
    let text = '';
    for (const chunk of chunks) text += decoder.decode(chunk, { stream: true });
    return (text + decoder.decode()).replace(/\n+$/u, '');
  }

  /** A case pattern as a RegExp source: quoted text literal, unquoted `*` `?` match. */
  private async pattern(word: Word, state: State, fds: Fds): Promise<string> {
    let source = '';
    for (const part of word.parts) {
      const text =
        part.kind === 'literal'
          ? part.text
          : part.kind === 'parameter'
            ? this.parameter(part.name, state)
            : await this.substitute(part.body, state, fds);
      source += part.quoted ? escapeRegExp(text) : globSource(text);
    }
    return `^${source}$`;
  }
}

const escapeRegExp = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&');

function globSource(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '*') out += '.*';
    else if (c === '?') out += '.';
    else if (c === '\\' && i + 1 < text.length) out += escapeRegExp(text[++i]!);
    else if (c === '[') throw new NotImplementedError('shell.script.case-class', text);
    else out += escapeRegExp(c);
  }
  return out;
}

/** One pipeline link: chunks in order, end when the writer's stage ends. */
function pipe(): { writer: Writer; reader: StdinReader; close(): void } {
  const chunks: Uint8Array[] = [];
  let closed = false;
  let wake: (() => void) | undefined;
  const notify = (): void => {
    const resume = wake;
    wake = undefined;
    resume?.();
  };
  return {
    writer: {
      write(chunk) {
        chunks.push(typeof chunk === 'string' ? encoder.encode(chunk) : new Uint8Array(chunk));
        notify();
      },
    },
    reader: {
      async read() {
        for (;;) {
          const chunk = chunks.shift();
          if (chunk !== undefined) return chunk;
          if (closed) return null;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      },
    },
    close() {
      closed = true;
      notify();
    },
  };
}
