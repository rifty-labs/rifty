/**
 * What a sh file runs (ADR-0618): dash's builtins and the `/bin` programs
 * below, each with the one check of its admitted forms. Preflight calls it on
 * a command's literal words before the file's first effect, the run on the
 * expanded words before the command's own effect; anything else is refused by
 * name. A child process of the script is never admitted: only `exec` hands the
 * process, its stdin untouched, to a program.
 */
import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { DASH_BUILTIN_NAMES, MISSING_BUILTIN_NAMES } from './command-names.ts';
import { programDirName } from './program-dirs.ts';
import { type Command, type Program, type Word, parseScript } from './script-syntax.ts';
import { parseShInvocation } from './sh-invocation.ts';
import type { StdinReader, Writer } from './types.ts';

/** A command's arguments: exact up to the first word whose field count is known only when run. */
type Args = readonly (string | undefined)[];
/** Where a command runs: the script's own shell, stdin not the process's, redirects in force (`own`: its own). */
export interface Use {
  readonly top: boolean;
  readonly piped: boolean;
  readonly redirected: boolean;
  readonly own: boolean;
}

const gap = (name: string, what: string): never => {
  throw new NotImplementedError(`shell.script.${name}`, what);
};
const show = (name: string, args: Args): string =>
  [name, ...args.map((word) => word ?? '…')].join(' ');

/** Every name dash itself runs (`command -v` prints the name). */
export const DASH_BUILTINS: ReadonlySet<string> = new Set([
  ...DASH_BUILTIN_NAMES,
  ...MISSING_BUILTIN_NAMES,
  ':',
]);

export const TEST_UNARY = new Set(['-z', '-n', '-e', '-f', '-d', '-x', '-s']);
export const TEST_BINARY: Readonly<Record<string, (a: number, b: number) => boolean>> = {
  '=': (a, b) => a === b,
  '!=': (a, b) => a !== b,
  '-eq': (a, b) => a === b,
  '-ne': (a, b) => a !== b,
  '-lt': (a, b) => a < b,
  '-le': (a, b) => a <= b,
  '-gt': (a, b) => a > b,
  '-ge': (a, b) => a >= b,
};
/** sed pattern and replacement characters with a meaning (GNU BRE, `&`, `\`): refused. */
export const SED_SPECIAL = '.*[]^$\\&\n';

/** Each admitted command and its check; `open`: more fields may follow `args`. */
export const COMMANDS: Readonly<Record<string, (args: Args, open: boolean, use: Use) => void>> = {
  ':': () => {},
  true: () => {},
  false: () => {},
  echo: () => {},
  exit: (args, open) => {
    if ((!open && args.length > 1) || (args[0] !== undefined && !/^\d+$/u.test(args[0])))
      gap('exit', show('exit', args));
  },
  export: (args, open) => {
    if ((!open && args.length === 0) || args.some((w) => w !== undefined && !/^[a-zA-Z_]\w*(=|$)/u.test(w)))
      gap('export', show('export', args));
  },
  command: (args, open) => {
    if (args[0] !== undefined && args[0] !== '-v') gap('command', show('command', args));
    if (!open && args.length !== 2) gap('command', show('command', args));
  },
  test: (args, open) => checkTest('test', args, open),
  '[': (args, open) => checkTest('[', args, open),
  dirname: (args, open) => {
    if ((!open && args.length !== 1) || args.length > 1 || args[0]?.startsWith('-'))
      gap('dirname', show('dirname', args));
  },
  uname: (args, open) => {
    if (args.some((w) => w !== undefined && w !== '-s') || (!open && args.length > 1))
      gap('uname', show('uname', args));
  },
  sed: (args, open, use) => {
    if (!use.piped) gap('sed', `${show('sed', args)}: reads the process's stdin`);
    if (!open) sedScript(args);
  },
  exec: checkExec,
};

/**
 * The one check of a command; `undefined` name: known when run. A name rifty
 * does not run is refused when reached (`reached`): a launcher names
 * programs in branches Linux never takes (`cygpath`).
 */
export function checkCommand(
  name: string | undefined,
  args: Args,
  open: boolean,
  use: Use,
  reached: boolean,
): void {
  if (name === undefined) return;
  if (Object.hasOwn(COMMANDS, name)) return COMMANDS[name]!(args, open, use);
  if (DASH_BUILTINS.has(name)) gap('builtin', show(name, args));
  if (reached)
    gap('external-command', `${show(name, args)}: a script runs dash's builtins and hands off with exec`);
}

/** In the script's own shell only, descriptors unredirected; node without options, sh on a file. */
function checkExec(args: Args, open: boolean, use: Use): void {
  const [target, ...rest] = args;
  if (args.length === 0 && !open) {
    if (use.own) gap('exec', 'exec with redirects: this process keeps them');
    return;
  }
  if (!use.top || use.redirected)
    gap('exec', `${show('exec', args)}: only the script's own shell, its descriptors unredirected`);
  if (target === undefined) return;
  if (target.startsWith('-')) gap('exec', show('exec', args));
  const name = target.includes('/') ? programDirName(target) : target;
  if (name === 'node' && rest[0]?.startsWith('-'))
    throw new NotImplementedError('child_process.sh.exec-node-option', show('exec', args));
  if (name === 'sh' && !open && rest.every((w) => w !== undefined) && parseShInvocation(rest).kind !== 'file')
    gap('exec', show('exec', args));
}

/**
 * What `exec` can make of this process: node, sh, or a file. A builtin's name
 * or a program dir's other program is refused: preflight checks a literal
 * target, the run the path it found (a missing one is dash's 127 first).
 */
export function checkExecTarget(target: string): void {
  const name = target.includes('/') ? programDirName(target) : target;
  if (name === undefined || name === 'node' || name === 'sh') return;
  if (target.includes('/') || Object.hasOwn(COMMANDS, name) || DASH_BUILTINS.has(name))
    gap('exec', `exec ${target}: rifty's process becomes node or a sh file only`);
}

/** `test`/`[` from the operator tables: `s`, `op s`, `s op s`, each with one leading `!` (dash parts from POSIX past one). */
function checkTest(name: string, words: Args, open: boolean): void {
  // Fields after an unquoted expansion: the form is known when run.
  if (open) return;
  const args = name === '[' ? words.slice(0, -1) : words;
  const negated = args[0] === '!' && args[1] !== '!' && form(args.slice(1));
  if ((name === '[' && words.at(-1) !== ']') || !(form(args) || negated))
    gap('test', show(name, words));
}

const binary = (op: string | undefined): boolean => op === undefined || Object.hasOwn(TEST_BINARY, op);

/** `s`, `op s` or `s op s`; `undefined`: a word known only when run. */
function form(args: Args): boolean {
  if (args.length <= 1) return true;
  if (args.length === 3) return binary(args[1]);
  return args.length === 2 && (args[0] === undefined || TEST_UNARY.has(args[0]));
}

/** POSIX `test` on a checked form; dash's diagnostics. */
export function runTest(
  name: string,
  words: readonly string[],
  fs: FsSync,
  cwd: string,
  error: (message: string) => void,
): number {
  const all = name === '[' ? words.slice(0, -1) : words;
  const negate = !form(all);
  const args = negate ? all.slice(1) : all;
  let result: boolean;
  if (args.length <= 1) result = (args[0] ?? '') !== '';
  else if (args.length === 2) result = unary(args[0]!, args[1]!, fs, cwd);
  else {
    const [left, op, right] = args as [string, string, string];
    if (op === '=' || op === '!=') result = TEST_BINARY[op]!(left === right ? 0 : 1, 0);
    else {
      const bad = [left, right].find((n) => !/^\s*[-+]?\d+\s*$/u.test(n));
      if (bad !== undefined) {
        error(`${name}: Illegal number: ${bad}`);
        return 2;
      }
      // Beyond a double's exact integers dash (intmax_t) and rifty part.
      if ([left, right].some((n) => n.replace(/\D/gu, '').length > 15)) gap('test', show(name, words));
      result = TEST_BINARY[op]!(Number(left), Number(right));
    }
  }
  return result !== negate ? 0 : 1;
}

function unary(op: string, operand: string, fs: FsSync, cwd: string): boolean {
  if (op === '-z') return operand === '';
  if (op === '-n') return operand !== '';
  if (operand === '') return false;
  const stat = fs.statSyncOrNull(operand.startsWith('/') ? operand : `${cwd}/${operand}`);
  if (stat === null) return false;
  if (op === '-f') return stat.isFile;
  if (op === '-d') return stat.isDirectory;
  if (op === '-s') return (stat.size ?? 0) > 0;
  // As root is not this machine's user: an execute bit, read from the file's mode.
  if (op === '-x') return ((stat.mode ?? 0) & 0o111) !== 0;
  return true;
}

/** GNU `sed [-e] s<d>text<d>text<d>[g]`: literal text only, the delimiter escaped. */
function sedScript(args: Args): { from: string; to: string; global: boolean } | undefined {
  const refuse = (): never => gap('sed', show('sed', args));
  const script = args[0] === '-e' ? args[1] : args[0];
  if (args.length !== (args[0] === '-e' ? 2 : 1) || script?.startsWith('-')) refuse();
  if (script === undefined) return;
  const delimiter = script[1];
  if (script[0] !== 's' || !delimiter || SED_SPECIAL.includes(delimiter)) refuse();
  const pieces: string[] = [];
  let piece = '';
  for (let i = 2; i < script.length; i++) {
    const c = script[i]!;
    if (c === '\\' && (script[i + 1] === delimiter || script[i + 1] === '\\')) piece += script[++i];
    else if (c === delimiter) {
      pieces.push(piece);
      piece = '';
    } else if (SED_SPECIAL.includes(c)) refuse();
    else piece += c;
  }
  pieces.push(piece);
  const [from, to, flags] = pieces;
  if (pieces.length !== 3 || !from || (flags !== '' && flags !== 'g')) refuse();
  return { from: from!, to: to!, global: flags === 'g' };
}

/** One checked substitution over stdin, line by line as data arrives. */
export async function runSed(args: readonly string[], stdin: StdinReader, stdout: Writer) {
  const { from, to, global } = sedScript(args)!;
  const decoder = new TextDecoder();
  let pending = '';
  const edit = (line: string): string => line[global ? "replaceAll" : "replace"](from, () => to);
  const feed = (text: string, end: boolean): void => {
    pending += text;
    const lines = pending.split('\n');
    pending = end ? '' : lines.pop()!;
    const last = end ? lines.pop()! : undefined;
    for (const line of lines) stdout.write(`${edit(line)}\n`);
    if (last) stdout.write(edit(last));
  };
  for (let chunk = await stdin.read(); chunk; chunk = await stdin.read())
    feed(decoder.decode(chunk, { stream: true }), false);
  feed(decoder.decode(), true);
  return 0;
}

/** dash's echo: only a first `-n`, escapes always (`\c` ends all output). */
export function dashEcho(args: readonly string[]): string {
  const noNewline = args[0] === '-n';
  let out = '';
  for (const [index, arg] of (noNewline ? args.slice(1) : args).entries()) {
    if (index > 0) out += ' ';
    for (let i = 0; i < arg.length; i++) {
      const c = arg[i]!;
      if (c !== '\\' || i + 1 === arg.length) {
        out += c;
        continue;
      }
      const next = arg[++i]!;
      const named = ESCAPES[next];
      if (named !== undefined) out += named;
      else if (next === 'c') return out;
      else if (next === '0') {
        let digits = '';
        while (digits.length < 3 && /[0-7]/u.test(arg[i + 1] ?? '')) digits += arg[++i];
        out += String.fromCharCode(Number.parseInt(digits || '0', 8) & 0xff);
      } else out += `\\${next}`;
    }
  }
  return noNewline ? out : `${out}\n`;
}
const ESCAPES: Readonly<Record<string, string>> = {
  a: '\x07',
  b: '\b',
  e: '\x1b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  '\\': '\\',
};

/** GNU `dirname` of one operand. */
export function dirname(path: string): string {
  const trimmed = path.replace(/\/+$/u, '');
  if (trimmed === '') return path === '' ? '.' : '/';
  const slash = trimmed.lastIndexOf('/');
  if (slash < 0) return '.';
  return trimmed.slice(0, slash).replace(/\/+$/u, '') || '/';
}

/** `/dev/null` on 0 (`<`), 1 or 2 (`>`, `>>`), and `>&1`/`>&2` from 1 or 2; `undefined`: known when run. */
export function checkRedirect(op: string, fd: number, target: string | undefined): void {
  if (op === '<' ? fd !== 0 : fd !== 1 && fd !== 2) gap('fd', `${fd}${op}`);
  if (op === '>&' ? target !== '1' && target !== '2' : target !== '/dev/null')
    gap(op === '>&' ? 'fd' : 'redirect', `${fd}${op} ${target ?? '…'}`);
}

/** Parse a whole sh file and refuse, before its first effect, what rifty cannot run. */
export function preflightScript(source: string, path: string): Program {
  const program = parseScript(source, path);
  preflight(program, { top: true, piped: false, redirected: false, own: false });
  return program;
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

/** One field whatever it expands to: no unquoted expansion, no `"$@"`. */
const single = (word: Word): boolean =>
  word.parts.every(
    (p) => p.kind === 'literal' || (p.quoted && !(p.kind === 'parameter' && p.name === '@')),
  );

/** A `name=` word: an assignment (to the shell, or as `export`'s operand). */
export const ASSIGNMENT = /^[a-zA-Z_]\w*=/u;
/** Pathname patterns: `*`, `?` and a bracket expression. */
export const GLOB = /[*?]|\[.*\]/u;

function preflight(program: Program, at: Use): void {
  for (const { stages } of program) {
    for (const [index, command] of stages.entries()) {
      // A stage's stdin is a pipe; its own redirects apply to a compound's words too, not a simple command's.
      const stage: Use = {
        top: at.top && stages.length === 1,
        piped: at.piped || index > 0,
        redirected: at.redirected,
        own: false,
      };
      const own = command.redirects.length > 0;
      const use: Use = {
        ...stage,
        piped: stage.piped || command.redirects.some((r) => r.op === '<'),
        redirected: stage.redirected || own,
        own,
      };
      for (const { op, fd, target } of command.redirects) {
        words([target], stage);
        checkRedirect(op, fd, literal(target));
      }
      if (command.kind === 'if') {
        for (const branch of command.branches) {
          preflight(branch.condition, use);
          preflight(branch.body, use);
        }
        preflight(command.otherwise, use);
      } else if (command.kind === 'case') {
        words([command.subject], use, true);
        for (const arm of command.arms) {
          words(arm.patterns, use, true);
          for (const pattern of arm.patterns)
            if (unquoted(pattern).includes('[')) gap('case-class', pattern.raw);
          preflight(arm.body, use);
        }
      } else if (command.kind === 'subshell') preflight(command.body, { ...use, top: false });
      else simple(command, stage, use);
    }
  }
}

function simple(command: Extract<Command, { kind: 'simple' }>, stage: Use, use: Use): void {
  words(command.assignments, stage, true);
  for (const word of command.assignments) assignment(word);
  // dash's `export` takes its `name=value` operands as assignments: not globbed.
  const declares = command.words[0] !== undefined && literal(command.words[0]) === 'export';
  for (const [index, word] of command.words.entries()) {
    const operand = declares && index > 0 && ASSIGNMENT.test(word.raw);
    words([word], stage, operand);
    if (operand) assignment(word);
  }
  const known = command.words.findIndex((word) => !single(word));
  const exact = known < 0 ? command.words : command.words.slice(0, known);
  if (exact.length === 0) return;
  const [name, ...args] = exact.map(literal);
  checkCommand(name, args, known >= 0, use, false);
  if (name === 'exec' && args[0] !== undefined) checkExecTarget(args[0]);
}

/** The unquoted literal text of a word (where `~`, globs and classes act). */
function unquoted(word: Word): string {
  return word.parts
    .map((part) => (part.kind === 'literal' && !part.quoted ? part.text : ''))
    .join('');
}

/** An assignment rifty runs as dash: not `IFS` (rifty splits on the default only), no `~` dash would expand. */
function assignment(word: Word): void {
  if (word.raw.startsWith('IFS=')) gap('ifs', word.raw);
  for (const part of word.parts)
    if (part.kind === 'literal' && !part.quoted && /[=:]~/u.test(part.text)) gap('tilde', word.raw);
}

/** Substitutions run in a subshell with the stdin the words see. */
function words(list: readonly Word[], at: Use, patternless = false): void {
  for (const word of list) {
    const first = word.parts[0];
    if (first?.kind === 'literal' && !first.quoted && first.text.startsWith('~'))
      gap('tilde', word.raw);
    for (const part of word.parts) {
      if (part.kind === 'substitution') preflight(part.body, { ...at, top: false });
      else if (!patternless && part.kind === 'literal' && !part.quoted && GLOB.test(part.text))
        gap('pathname', word.raw);
    }
  }
}
