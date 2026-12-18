/**
 * Run a sh file as Linux `/bin/sh` (dash) does (ADR-0618). The whole file is
 * parsed and preflighted before its first effect; words expand when their
 * command is selected. `exec` in the script's own shell ends the walk with a
 * handoff the caller performs (the same process becomes the program); in a
 * subshell, pipeline stage or substitution — another process under dash — the
 * program runs as a child and that subshell ends with its status.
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
import { builtinCommands } from './builtins.ts';
import { SHELL_RUN_PROGRAM_NAMES } from './command-names.ts';
import { DEFAULT_PATH, isProgramDir, pathDirectories, pathKind } from './executable-file.ts';
import { checkSed, checkTest, checkUname, dashEcho, runSed, runTest } from './script-commands.ts';
import { type Command, type Program, type Word, parseScript } from './script-syntax.ts';
import type { ProcessExit, ShellCommand, StdinReader, Writer } from './types.ts';

export interface ScriptStdio {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdin?: StdinReader;
  readonly stdout: Writer;
  readonly stderr: Writer;
}

export interface ScriptIo extends ScriptStdio {
  readonly fileSystem?: FsSync;
  /** Programs the runtime provides by name in a program dir (`node`, `ps`, `kill`). */
  readonly programs: readonly string[];
  /** Start `file` (a path as found, or a program dir path) as a child of the script's process. */
  spawn(
    file: string,
    argv: readonly string[],
    stdio: ScriptStdio,
  ): Promise<ProcessExit | { code: null; signal: string }>;
}

export type ScriptEnd =
  | { readonly kind: 'exit'; readonly code: number }
  /** `exec file argv…` in the script's shell: the caller replaces the process (execvp on `env.PATH`). */
  | {
      readonly kind: 'exec';
      readonly file: string;
      readonly argv: readonly string[];
      readonly cwd: string;
      readonly env: Readonly<Record<string, string>>;
    };

const SIGNALS: Readonly<Record<string, number>> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGKILL: 9,
  SIGUSR1: 10,
  SIGUSR2: 12,
  SIGPIPE: 13,
  SIGALRM: 14,
  SIGTERM: 15,
};
const SPECIAL = new Set([':', 'exec', 'exit', 'export']);
const REGULAR = new Set(['echo', 'printf', 'true', 'false', 'cd', 'pwd', 'test', '[', 'command']);
/** Programs only a script runs (dash finds them in `/bin`); the terminal keeps its own set. */
const SCRIPT_PROGRAMS = new Set(['sed', 'uname']);
/** Shell commands a script cannot run as programs yet. */
const UNRUNNABLE = new Set(['env', 'npx', 'which']);
const NAME = /^[a-zA-Z_]\w*$/u;
const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** `exit`, a fatal special-builtin error, or a subshell's `exec`: the (sub)shell ends. */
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
  const program = parseScript(source, path);
  preflight(program);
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
  const runner = new Runner(io, fs, path, source);
  const fds = { stdin: io.stdin, stdout: io.stdout, stderr: io.stderr };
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

/** A word's text when no part needs expansion; `undefined` otherwise. */
function literal(word: Word): string | undefined {
  let text = '';
  for (const part of word.parts) {
    if (part.kind !== 'literal') return;
    text += part.text;
  }
  return text;
}

/** Refuse, before any effect, every form of a literal command rifty does not run. */
function preflight(program: Program): void {
  for (const { stages } of program) {
    for (const command of stages) {
      for (const redirect of command.redirects) words([redirect.target]);
      if (command.kind === 'if') {
        for (const branch of command.branches) {
          preflight(branch.condition);
          preflight(branch.body);
        }
        preflight(command.otherwise);
      } else if (command.kind === 'case') {
        words([command.subject], true);
        for (const arm of command.arms) {
          words(arm.patterns, true);
          preflight(arm.body);
        }
      } else if (command.kind === 'subshell') preflight(command.body);
      else {
        words(command.assignments, true);
        words(command.words);
        simple(command);
      }
    }
  }
}

function words(list: readonly Word[], patternless = false): void {
  for (const word of list) {
    const first = word.parts[0];
    if (first?.kind === 'literal' && !first.quoted && first.text.startsWith('~'))
      throw new NotImplementedError('shell.script.tilde', word.raw);
    for (const part of word.parts) {
      if (part.kind === 'substitution') preflight(part.body);
      else if (!patternless && part.kind === 'literal' && !part.quoted && /[*?]/u.test(part.text))
        throw new NotImplementedError('shell.script.pathname', word.raw);
    }
  }
}

function simple(command: Extract<Command, { kind: 'simple' }>): void {
  const values = command.words.map(literal);
  let index = 0;
  while (values[index] === 'command') {
    if (values[index + 1] === '-v') return;
    if (values[index + 1]?.startsWith('-'))
      throw new NotImplementedError('shell.script.command', values.join(' '));
    index++;
  }
  const name = values[index];
  const args = values.slice(index + 1);
  checkForms(name, args, command.words.length === 0 && command.redirects.length > 0, command);
}

/** Shared by preflight (literal words, `undefined` when dynamic) and the run (expanded words). */
function checkForms(
  name: string | undefined,
  args: readonly (string | undefined)[],
  redirectOnly: boolean,
  command?: Extract<Command, { kind: 'simple' }>,
): void {
  const refuse = (feature: string): never => {
    throw new NotImplementedError(
      `shell.script.${feature}`,
      command?.words.map((word) => word.raw).join(' ') ?? `${name} ${args.join(' ')}`,
    );
  };
  if (redirectOnly) return;
  if (name === 'exec' && args.length === 0 && command?.redirects.length) refuse('exec');
  if (name === 'exec' && args[0]?.startsWith('-')) refuse('exec');
  if (name === 'test' || name === '[') checkTest(name, args);
  else if (name === 'sed') checkSed(args);
  else if (name === 'uname') checkUname(args);
  else if (name === 'export' && (args.length === 0 || args[0]?.startsWith('-'))) refuse('export');
  else if ((name === 'cd' || name === 'pwd') && args.some((arg) => arg?.startsWith('-')))
    refuse(name);
  else if (name === 'pwd' && args.length) refuse('pwd');
  else if (name !== undefined && UNRUNNABLE.has(name)) refuse('program');
}

type Found =
  | { readonly kind: 'builtin' }
  | { readonly kind: 'file' | 'machine' | 'command'; readonly path: string }
  /** Nothing to run (127), or only a non-file (`./dir`: 126; on `PATH`: reported, 127). */
  | { readonly kind: 'missing'; readonly denied: boolean; readonly status: number };

class Runner {
  #commands?: Record<string, ShellCommand>;
  constructor(
    private readonly io: ScriptIo,
    private readonly fs: FsSync,
    private readonly name: string,
    private readonly source: string,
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
    const own = await this.redirect(command.redirects, state, fds);
    if (own === null) return;
    if (command.kind === 'subshell') {
      state.status = await this.subshell((s) => this.list(command.body, s, own, false), state);
    } else if (command.kind === 'if') {
      for (const branch of command.branches) {
        await this.list(branch.condition, state, own, main);
        if (state.status === 0) return this.list(branch.body, state, own, main);
      }
      state.status = 0;
      await this.list(command.otherwise, state, own, main);
    } else {
      const subject = (await this.expand(command.subject, state, fds, false)).join('');
      for (const arm of command.arms) {
        for (const pattern of arm.patterns) {
          if (new RegExp(await this.pattern(pattern, state, fds), 'su').test(subject)) {
            state.status = 0;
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
    for (const word of command.words)
      fields.push(...(await this.expand(word, state, fds, true, track)));
    const assignments: [string, string][] = [];
    for (const word of command.assignments) {
      const equals = word.raw.indexOf('=');
      const value = (await this.expand(word, state, fds, false, track)).join('');
      assignments.push([word.raw.slice(0, equals), value.slice(value.indexOf('=') + 1)]);
    }
    const at = command.words[0]?.at ?? command.assignments[0]?.at ?? 0;
    if (fields.length === 0) {
      for (const [name, value] of assignments) state.vars.set(name, value);
      const own = await this.redirect(command.redirects, state, fds);
      if (own !== null) state.status = track.status;
      return;
    }
    let [name, ...args] = fields as [string, ...string[]];
    while (name === 'command' && args.length && args[0] !== '-v')
      [name, ...args] = args as [string];
    checkForms(name, args, false);
    const special = SPECIAL.has(name);
    if (special) for (const [key, value] of assignments) state.vars.set(key, value);
    const own = await this.redirect(command.redirects, state, fds);
    if (own === null) return;
    const env = this.env(state, special ? [] : assignments);
    state.status = await this.run(name, args, state, own, env, at, main);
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

  private async run(
    name: string,
    args: readonly string[],
    state: State,
    fds: Fds,
    env: Record<string, string>,
    at: number,
    main: boolean,
  ): Promise<number> {
    const fatal = (message: string): never => {
      this.report(fds, at, message);
      throw new Exit(2);
    };
    switch (name) {
      case ':':
      case 'true':
        return 0;
      case 'false':
        return 1;
      case 'echo':
        fds.stdout.write(dashEcho(args));
        return 0;
      case 'printf':
        return this.program('printf', args, state, fds, env);
      case 'pwd':
        fds.stdout.write(`${state.cwd}\n`);
        return 0;
      case 'test':
      case '[':
        return runTest(name, args, this.fs, state.cwd, (m) => this.report(fds, at, m));
      case 'exit': {
        const code = args[0] ?? String(state.status);
        if (!/^\d+$/u.test(code)) fatal(`exit: Illegal number: ${code}`);
        throw new Exit(Number(code) & 255);
      }
      case 'export':
        for (const arg of args) {
          const equals = arg.indexOf('=');
          const key = equals < 0 ? arg : arg.slice(0, equals);
          if (!NAME.test(key)) fatal(`export: ${arg}: bad variable name`);
          if (equals >= 0) state.vars.set(key, arg.slice(equals + 1));
          state.exported.add(key);
        }
        return 0;
      case 'cd':
        return this.cd(args[0] ?? state.vars.get('HOME') ?? '/', state, fds, at);
      case 'command':
        return this.commandV(args.slice(1), state, fds);
      case 'exec': {
        if (args.length === 0) return 0;
        const [file, ...argv] = args as [string, ...string[]];
        if (main) throw new Exec({ kind: 'exec', file, argv, cwd: state.cwd, env });
        throw new Exit(await this.run(file, argv, state, fds, env, at, false));
      }
    }
    const found = this.lookup(name, state);
    if (found.kind === 'missing') {
      this.report(fds, at, `${name}: ${found.denied ? 'Permission denied' : 'not found'}`);
      return found.status;
    }
    if (found.kind === 'builtin' || found.kind === 'command')
      return this.program(name, args, state, fds, env);
    return status(
      await this.io.spawn(found.path, args, {
        cwd: state.cwd,
        env,
        stdout: fds.stdout,
        stderr: fds.stderr,
        ...(fds.stdin === undefined ? {} : { stdin: fds.stdin }),
      }),
    );
  }

  /** A program dir's program this machine runs in the script's own realm (`cat`, `sed` …). */
  private async program(
    name: string,
    args: readonly string[],
    state: State,
    fds: Fds,
    env: Record<string, string>,
  ): Promise<number> {
    checkForms(name, args, false);
    if (name === 'sed') return runSed(args, this.fs, state.cwd, fds.stdin, fds.stdout);
    if (name === 'uname') {
      fds.stdout.write('Linux\n');
      return 0;
    }
    // `cd`, `which`, `jobs`, `help` are excluded by name; nothing here calls their hooks.
    this.#commands ??= builtinCommands(
      () => {},
      () => ({ kind: 'miss', reason: 'bare' }),
      () => [],
      () => [],
    );
    const command = this.#commands[name];
    if (command === undefined) throw new NotImplementedError('shell.script.program', name);
    const result = await command([...args], {
      cwd: state.cwd,
      env,
      fileSystem: this.fs,
      stdout: fds.stdout,
      stderr: fds.stderr,
      ...(fds.stdin === undefined ? {} : { stdin: fds.stdin }),
    });
    return typeof result === 'number' ? result : status(result);
  }

  /** dash's search: builtins, then `PATH` in order (a file, or this machine's program in a program dir). */
  private lookup(name: string, state: State): Found {
    if (SPECIAL.has(name) || REGULAR.has(name)) return { kind: 'builtin' };
    const own = (dir: string): Found | undefined => {
      const path = `${dir === '/' ? '' : dir}/${name}`;
      if (this.io.programs.includes(name) || name === 'sh') return { kind: 'machine', path };
      if (SCRIPT_PROGRAMS.has(name) || SHELL_RUN_PROGRAM_NAMES.has(name))
        return { kind: 'command', path };
    };
    if (name.includes('/')) {
      const path = normalizePath(isAbsolute(name) ? name : joinPath(state.cwd, name));
      const kind = pathKind(this.fs, path);
      if (kind === 'file') return { kind: 'file', path: name };
      if (kind === 'other') return { kind: 'missing', denied: true, status: 126 };
      const slash = path.lastIndexOf('/');
      const dir = path.slice(0, slash) || '/';
      const program = isProgramDir(dir, path.slice(slash + 1)) ? own(dir) : undefined;
      return program ?? { kind: 'missing', denied: false, status: 127 };
    }
    let denied = false;
    for (const dir of pathDirectories(state.vars.get('PATH') ?? DEFAULT_PATH, state.cwd)) {
      const path = joinPath(dir, name);
      const kind = pathKind(this.fs, path);
      if (kind === 'file') return { kind: 'file', path };
      if (kind === 'other') denied = true;
      else if (isProgramDir(dir, name)) {
        const found = own(dir);
        if (found) return found;
      }
    }
    return { kind: 'missing', denied, status: 127 };
  }

  private commandV(names: readonly string[], state: State, fds: Fds): number {
    let code = 0;
    for (const name of names) {
      const found = this.lookup(name, state);
      if (found.kind === 'missing') code = 1;
      else fds.stdout.write(`${found.kind === 'builtin' ? name : found.path}\n`);
    }
    return code;
  }

  private cd(target: string, state: State, fds: Fds, at: number): number {
    const path = normalizePath(isAbsolute(target) ? target : joinPath(state.cwd, target));
    if (this.fs.statSyncOrNull(path)?.isDirectory !== true) {
      this.report(fds, at, `cd: can't cd to ${target}`);
      return 2;
    }
    const previous = state.vars.get('PWD');
    if (previous !== undefined) state.vars.set('OLDPWD', previous);
    state.vars.set('PWD', path);
    state.cwd = path;
    return 0;
  }

  /** Apply redirects in order; `null` when one fails (reported, status 2). */
  private async redirect(
    redirects: Extract<Command, { kind: 'simple' }>['redirects'],
    state: State,
    fds: Fds,
  ): Promise<Fds | null> {
    let own: Fds = fds;
    for (const { op, fd, target } of redirects) {
      const word = (await this.expand(target, state, fds, false)).join('');
      const path = normalizePath(isAbsolute(word) ? word : joinPath(state.cwd, word));
      if (op === '>&') {
        const source = Number(word);
        if (source === 0) throw new NotImplementedError('shell.script.fd', `${fd}>&0`);
        const writer = source === 1 ? own.stdout : own.stderr;
        own = fd === 1 ? { ...own, stdout: writer } : { ...own, stderr: writer };
        continue;
      }
      try {
        if (op === '<') {
          const bytes = path === '/dev/null' ? new Uint8Array() : this.fs.readFileBytesSync(path);
          own = { ...own, stdin: once(bytes) };
          continue;
        }
        const writer = path === '/dev/null' ? { write() {} } : this.open(path, op === '>>');
        own = fd === 2 ? { ...own, stderr: writer } : { ...own, stdout: writer };
      } catch (error) {
        if (!(error instanceof VfsError)) throw error;
        const reason =
          error.code === 'ENOENT'
            ? op === '<'
              ? 'No such file'
              : 'Directory nonexistent'
            : error.code;
        this.report(fds, target.at, `cannot ${op === '<' ? 'open' : 'create'} ${word}: ${reason}`);
        state.status = 2;
        return null;
      }
    }
    return own;
  }

  private open(path: string, append: boolean): Writer {
    if (!append || !this.fs.existsSync(path)) this.fs.writeFileSync(path, new Uint8Array());
    return {
      write: (chunk) => {
        this.fs.writeFileRangeSync(
          path,
          typeof chunk === 'string' ? encoder.encode(chunk) : chunk,
          null,
        );
      },
    };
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
            if (part.quoted) {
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
    if (split) {
      for (const field of fields) {
        if (/[*?]/u.test(field) && word.parts.some((p) => p.kind !== 'literal' && !p.quoted))
          throw new NotImplementedError('shell.script.pathname', word.raw);
      }
    }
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

  /** A case pattern as a RegExp source: quoted text literal, unquoted `*` `?` `[…]` match. */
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

function status(exit: ProcessExit | { code: null; signal: string }): number {
  if (exit.code !== null) return exit.code;
  return 128 + (SIGNALS[exit.signal] ?? 0);
}

function once(bytes: Uint8Array): StdinReader {
  let done = false;
  return {
    read: async () => {
      if (done) return null;
      done = true;
      return bytes.length ? bytes : null;
    },
  };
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
