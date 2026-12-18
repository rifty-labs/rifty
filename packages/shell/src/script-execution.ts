/**
 * Run a sh file as dash (ADR-0618): preflight first; each command's check
 * (script-commands.ts) judges its expanded words before its effect. No child:
 * a top-level `exec` ends the walk with a handoff to the caller (same process).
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
import { escapeRegExp } from './commands/_shared.ts';
import { dirOf } from './commands/dirname.ts';
import { DEFAULT_PATH, classifyExecutable, pathKind } from './executable-file.ts';
import { programDirName } from './program-dirs.ts';
import {
  ASSIGNMENT,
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
import type { Command, Program, Word } from './script-syntax.ts';
import type { StdinReader, Writer } from './types.ts';

export interface ScriptIo {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdout: Writer;
  readonly stderr: Writer;
  readonly fileSystem?: FsSync;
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
  const runner = new Runner(fs, path, source, fds);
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
  /** A file, or a program of rifty's machine (`name`: canonical); `path` as dash spells it. */
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'program'; readonly name: string; readonly path: string }
  /** Nothing to run (127), or only a non-file (`./dir`: 126; on `PATH`: reported, 127). */
  | { readonly kind: 'missing'; readonly denied: boolean; readonly status: number };

class Runner {
  constructor(
    private readonly fs: FsSync,
    private readonly name: string,
    private readonly source: string,
    /** The process's own descriptors: the only ones an `exec`ed program takes. */
    private readonly root: Fds,
  ) {}

  private report(fds: Fds, at: number, message: string): void {
    const line = this.source.slice(0, at).split('\n').length;
    fds.stderr.write(`${this.name}: ${line}: ${message}\n`);
  }

  async list(program: Program, state: State, fds: Fds, main: boolean): Promise<void> {
    for (const { join, stages } of program) {
      if ((join === '&&' && state.status !== 0) || (join === '||' && state.status === 0)) continue;
      if (stages.length === 1) await this.command(stages[0]!, state, fds, main);
      else await this.pipeline(stages, state, fds);
    }
  }

  /** Each stage a subshell: builtins only, so each runs to its end and the next reads its bytes; the last one's status. */
  private async pipeline(stages: readonly Command[], state: State, fds: Fds): Promise<void> {
    let stdin = fds.stdin;
    let status = 0;
    for (const [index, stage] of stages.entries()) {
      const out = index === stages.length - 1 ? undefined : collect();
      const stageFds = { stdin, stdout: out?.writer ?? fds.stdout, stderr: fds.stderr };
      status = await this.subshell((own) => this.command(stage, own, stageFds, false), state);
      stdin = out && reader(out.chunks);
    }
    state.status = status;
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
      // dash matches bytes: `?` is one byte of a UTF-8 character.
      const subject = (await this.expand(command.subject, state, own, false)).join('');
      const bytes = new TextDecoder('latin1').decode(encoder.encode(subject));
      for (const arm of command.arms) {
        for (const pattern of arm.patterns) {
          if (patternOf(pattern).test(bytes)) {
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
    checkCommand(name, args, use, true);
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
        return runTest(name, args, this.fs, state.cwd);
      case 'exit':
        throw new Exit(Number(args[0] ?? state.status));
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
        fds.stdout.write(`${found.kind === 'builtin' ? args[1] : found.path}\n`);
        return 0;
      }
      case 'exec': {
        if (args.length === 0) return 0;
        const [file, ...argv] = args as [string, ...string[]];
        // execvp: a program on `PATH`, never a builtin; a file whose interpreter is missing is not found.
        const target = this.lookup(file, state.cwd, search, true);
        if (target.kind === 'missing' || target.kind === 'builtin') {
          const reason =
            target.kind === 'missing' && target.denied ? 'Permission denied' : 'not found';
          this.report(fds, at, `exec: ${file}: ${reason}`);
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
        // A file as execvp found it (a sh file's `$0`); the runtime's program by the name given (its argv[0]).
        const found = target.kind === 'file' ? target.path : file;
        throw new Exec({ kind: 'exec', file: found, argv, cwd: state.cwd, env });
      }
    }
    const found = this.lookup(name, state.cwd, search);
    if (found.kind === 'missing') {
      this.report(fds, at, `${name}: ${found.denied ? 'Permission denied' : 'not found'}`);
      return found.status;
    }
    if (found.kind !== 'program')
      throw new NotImplementedError(
        'shell.script.external-command',
        `${name}: ${found.kind === 'file' ? found.path : name} would run as a child of the script`,
      );
    if (name === 'sed') return runSed(args, fds.stdin ?? EMPTY, fds.stdout);
    fds.stdout.write(name === 'uname' ? 'Linux\n' : `${dirOf(args[0]!)}\n`);
    return 0;
  }

  /** dash's search: builtins and reserved words (not for `exec`), then `PATH` in order, each entry as written. */
  private lookup(name: string, cwd: string, search: string | undefined, execvp = false): Found {
    if (!execvp && (DASH_BUILTINS.has(name) || KEYWORDS.has(name))) return { kind: 'builtin' };
    if (name.includes('/')) return this.at(name, cwd, execvp) ?? MISSING;
    let denied = false;
    for (const entry of (search ?? DEFAULT_PATH).split(':')) {
      const found = this.at(entry === '' ? name : `${entry}/${name}`, cwd, execvp);
      if (found?.kind === 'missing') denied = true;
      else if (found) return found;
    }
    return { kind: 'missing', denied, status: 127 };
  }

  /** What `spelled` names, judged by its canonical path (links, `.`, `..`, `//` resolved); `undefined`: nothing. */
  private at(spelled: string, cwd: string, execvp: boolean): Found | undefined {
    const path = canonical(this.fs, isAbsolute(spelled) ? spelled : `${cwd}/${spelled}`);
    const kind = pathKind(this.fs, path);
    if (kind === 'other') return { kind: 'missing', denied: true, status: 126 };
    // A trailing `/` names a directory only; execvp finds no file whose interpreter is missing.
    if (kind === 'file')
      return spelled.endsWith('/') ||
        (execvp && classifyExecutable(this.fs.readFileBytesSync(path)).kind === 'bad-interpreter')
        ? undefined
        : { kind: 'file', path: spelled };
    const name = programDirName(path);
    return name !== undefined && PROGRAMS.has(name)
      ? { kind: 'program', name, path: spelled }
      : undefined;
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
      if (/[*?[]/u.test(text)) throw new NotImplementedError('shell.script.pathname', word.raw);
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
    const { chunks, writer: stdout } = collect();
    const code = await this.subshell(
      (own) => this.list(body, own, { ...fds, stdout }, false),
      state,
    );
    if (track) track.status = code;
    let text = '';
    for (const chunk of chunks) text += decoder.decode(chunk, { stream: true });
    return (text + decoder.decode()).replace(/\n+$/u, '');
  }
}

/** A checked case pattern (literal ASCII): quoted text literal, unquoted `*` and `?` match. */
function patternOf(word: Word): RegExp {
  let source = '';
  for (const part of word.parts) {
    const text = part.kind === 'literal' ? part.text : '';
    for (const c of text)
      source += part.quoted
        ? escapeRegExp(c)
        : c === '*'
          ? '.*'
          : c === '?'
            ? '.'
            : escapeRegExp(c);
  }
  return new RegExp(`^${source}$`, 's');
}

const MISSING: Found = { kind: 'missing', denied: false, status: 127 };

/** `path` with each directory's links, `.`, `..` and `//` resolved, then a link it names followed. */
function canonical(fs: FsSync, asked: string): string {
  let path = asked;
  for (let hops = 0; hops < 40; hops++) {
    const bare = path.replace(/\/+$/u, '');
    const slash = bare.lastIndexOf('/');
    const dir = bare.slice(0, slash) || '/';
    const at = joinPath(safeRealpath(fs, dir) ?? normalizePath(dir), bare.slice(slash + 1));
    const link = safeReadlink(fs, at);
    if (link === undefined) return at;
    path = isAbsolute(link) ? link : `${at.slice(0, at.lastIndexOf('/'))}/${link}`;
  }
  return path;
}

function safeReadlink(fs: FsSync, path: string): string | undefined {
  try {
    return fs.lstatSync(path).isSymbolicLink ? fs.readlinkSync(path) : undefined;
  } catch (error) {
    if (error instanceof VfsError) return undefined;
    throw error;
  }
}

/** A writer whose bytes are read once its command ends. */
function collect(): { chunks: Uint8Array[]; writer: Writer } {
  const chunks: Uint8Array[] = [];
  const write = (chunk: string | Uint8Array) =>
    void chunks.push(typeof chunk === 'string' ? encoder.encode(chunk) : new Uint8Array(chunk));
  return { chunks, writer: { write } };
}

const reader = (chunks: Uint8Array[]): StdinReader => ({
  read: async () => chunks.shift() ?? null,
});
