/**
 * The commands a sh file runs whose dash/GNU behavior differs from the
 * terminal's: dash `echo` and `test`, GNU `sed s` and `uname`. Each forms
 * check refuses what it does not run, by name: preflight calls it on literal
 * words before the first effect, the run calls it on the expanded ones.
 */
import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { programDirName } from './program-dirs.ts';
import { type Command, type Program, type Word, parseScript } from './script-syntax.ts';
import type { StdinReader, Writer } from './types.ts';

/** Shell commands a script cannot run as programs yet. */
const UNRUNNABLE = new Set(['env', 'npx', 'which']);

const gap = (name: string, what: string): never => {
  throw new NotImplementedError(`shell.script.${name}`, what);
};

/** A signal-ended child's status as dash reports it (`128 + n`). */
export const SIGNAL_NUMBERS: Readonly<Record<string, number>> = {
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

/** `/dev/null` and `>&1`/`>&2` only; `undefined` = a target known only when run. */
export function checkRedirect(op: string, target: string | undefined): void {
  if (op === '>&' && target === '0') gap('fd', '>&0');
  if (op !== '>&' && target !== undefined && target !== '/dev/null')
    gap('redirect', `${op} ${target}`);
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
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  '\\': '\\',
};

const UNARY = new Set(['-z', '-n', '-e', '-f', '-d', '-x', '-s']);
const COMPARE: Readonly<Record<string, (a: number, b: number) => boolean>> = {
  '=': (a, b) => a === b,
  '!=': (a, b) => a !== b,
  '-eq': (a, b) => a === b,
  '-ne': (a, b) => a !== b,
  '-lt': (a, b) => a < b,
  '-le': (a, b) => a <= b,
  '-gt': (a, b) => a > b,
  '-ge': (a, b) => a >= b,
};

/** The `test`/`[` forms rifty runs; `undefined` = a word known only when run. */
export function checkTest(name: string, words: readonly (string | undefined)[]): void {
  const args = name === '[' && words.at(-1) === ']' ? words.slice(0, -1) : words;
  const rest = negates(args) ? args.slice(1) : args;
  const refuse = (): never => gap('test', `${name} ${words.map((w) => w ?? '…').join(' ')}`);
  if (rest.length > 3 || (args.length === 4 && args[0] !== '!')) refuse();
  if (rest.length === 2 && rest[0]?.startsWith('-') && !UNARY.has(rest[0])) refuse();
  if (rest.length === 3 && rest[1]?.startsWith('-') && !(rest[1] in COMPARE)) refuse();
}

/** POSIX `test` by argument count; dash's diagnostics. */
export function runTest(
  name: string,
  words: readonly string[],
  fs: FsSync,
  cwd: string,
  error: (message: string) => void,
): number {
  checkTest(name, words);
  const fail = (message: string): number => {
    error(message);
    return 2;
  };
  if (name === '[' && words.at(-1) !== ']') return fail('[: missing ]');
  const args = name === '[' ? words.slice(0, -1) : words;
  const negate = negates(args) && args.length > 1;
  const rest = negate ? args.slice(1) : args;
  let result: boolean;
  if (rest.length === 0) result = false;
  else if (rest.length === 1) result = rest[0] !== '';
  else if (rest.length === 2) {
    const [op, operand] = rest as [string, string];
    if (!UNARY.has(op)) return fail(`${name}: ${op}: unexpected operator`);
    result = unary(op, operand, fs, cwd);
  } else {
    const [left, op, right] = rest as [string, string, string];
    const compare = COMPARE[op];
    if (compare === undefined) return fail(`${name}: ${op}: unexpected operator`);
    if (op === '=' || op === '!=') result = compare(left === right ? 0 : 1, 0);
    else {
      const bad = [left, right].find((n) => !/^\s*[-+]?\d+\s*$/u.test(n));
      if (bad !== undefined) return fail(`${name}: Illegal number: ${bad}`);
      result = compare(Number(left), Number(right));
    }
  }
  return result !== negate ? 0 : 1;
}

/** A leading `!` negates, except in three words whose middle is a binary operator (POSIX). */
function negates(args: readonly (string | undefined)[]): boolean {
  return args[0] === '!' && !(args.length === 3 && Object.hasOwn(COMPARE, args[1] ?? ''));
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

/** `uname` / `uname -s`: this machine's kernel name (os.type()). */
export function checkUname(words: readonly (string | undefined)[]): void {
  if (words.some((word) => word !== '-s' && word !== '--kernel-name'))
    gap('uname', `uname ${words.map((w) => w ?? '…').join(' ')}`);
}

interface SedScript {
  readonly pattern: RegExp;
  readonly replacement: string;
}

/** GNU `sed [-e] s/re/replacement/[g]` on stdin: one substitution, basic regex subset. */
export function checkSed(words: readonly (string | undefined)[]): SedScript | undefined {
  const refuse = (): never => gap('sed', `sed ${words.map((w) => w ?? '…').join(' ')}`);
  let i = words[0] === '-e' ? 1 : 0;
  const script = words[i++];
  if (words.length === 0 || script?.startsWith('-') || words.length > i) refuse();
  return script === undefined ? undefined : (parseSubstitution(script) ?? refuse());
}

function parseSubstitution(script: string): SedScript | undefined {
  const delimiter = script[1];
  if (script[0] !== 's' || !delimiter || delimiter === '\\' || delimiter === '\n') return;
  const pieces: string[] = [];
  let piece = '';
  for (let i = 2; i < script.length; i++) {
    const c = script[i]!;
    if (c === '\\' && i + 1 < script.length) {
      const next = script[++i]!;
      piece += next === delimiter ? `\0${next}` : `\\${next}`;
    } else if (c === delimiter && pieces.length < 2) {
      pieces.push(piece);
      piece = '';
    } else piece += c;
  }
  if (pieces.length !== 2 || (piece !== '' && piece !== 'g')) return;
  const source = basicRegExp(pieces[0]!);
  const replacement = sedReplacement(pieces[1]!);
  if (source === undefined || replacement === undefined) return;
  return { pattern: new RegExp(source, piece === 'g' ? 'gu' : 'u'), replacement };
}

/** BRE → RegExp source: `.` `*` `^` `$` `\(…\)` and escaped literals; classes and intervals refused. */
function basicRegExp(bre: string): string | undefined {
  let out = '';
  for (let i = 0; i < bre.length; i++) {
    const c = bre[i]!;
    if (c === '\0') out += escape(bre[++i]!);
    else if (c === '\\') {
      const next = bre[++i]!;
      if (next === '(' || next === ')') out += next;
      else if (next === 'n') out += '\\n';
      else if ('\\.*[]^$/'.includes(next)) out += escape(next);
      else return;
    } else if (c === '[') return;
    else if (c === '^' && i !== 0) out += '\\^';
    else if (c === '$' && i !== bre.length - 1) out += '\\$';
    else if (c === '*' && (i === 0 || bre.slice(0, i) === '^' || bre.slice(i - 2, i) === '\\('))
      out += '\\*';
    else out += '.*^$'.includes(c) ? c : escape(c);
  }
  return out;
}

const escape = (c: string): string => c.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&');

function sedReplacement(text: string): string | undefined {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\0') out += text[++i] === '$' ? '$$' : text[i];
    else if (c === '&') out += '$&';
    else if (c === '$') out += '$$';
    else if (c === '\\') {
      const next = text[++i]!;
      if (/[1-9]/u.test(next)) out += `$${next}`;
      else if (next === 'n') out += '\n';
      else if (next === '&' || next === '\\' || next === '/') out += next;
      else return;
    } else out += c;
  }
  return out;
}

/** Run one checked substitution over stdin, line by line as data arrives. */
export async function runSed(
  words: readonly string[],
  stdin: StdinReader | undefined,
  stdout: Writer,
): Promise<number> {
  const { pattern, replacement } = checkSed(words)!;
  const decoder = new TextDecoder();
  let pending = '';
  const feed = (text: string, end: boolean): void => {
    pending += text;
    const lines = pending.split('\n');
    pending = end ? '' : lines.pop()!;
    const last = end ? lines.pop()! : undefined;
    for (const line of lines) stdout.write(`${line.replace(pattern, replacement)}\n`);
    if (last) stdout.write(last.replace(pattern, replacement));
  };
  for (let chunk = await stdin?.read(); chunk; chunk = await stdin?.read())
    feed(decoder.decode(chunk, { stream: true }), false);
  feed(decoder.decode(), true);
  return 0;
}

/** Parse a whole sh file and refuse, before its first effect, what rifty cannot run. */
export function preflightScript(source: string, path: string): Program {
  const program = parseScript(source, path);
  preflight(program);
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

/** A `name=` word: an assignment (to the shell, or as `export`'s operand). */
export const ASSIGNMENT = /^[a-zA-Z_]\w*=/u;

/**
 * Refuse, before any effect, every form of a literal command rifty does not run.
 * `top`: the script's own shell (not a pipeline stage, subshell or substitution);
 * `redirected`: inside a compound command with redirects.
 */
function preflight(program: Program, top = true, redirected = false): void {
  for (const { stages } of program) {
    const own = top && stages.length === 1;
    for (const command of stages) {
      for (const { op, target } of command.redirects) {
        words([target]);
        // A target known only when run is refused here, before the script's first effect.
        const text = literal(target);
        if (text === undefined) gap('redirect', `${op} ${target.raw}`);
        checkRedirect(op, text);
      }
      const under = redirected || command.redirects.length > 0;
      if (command.kind === 'if') {
        for (const branch of command.branches) {
          preflight(branch.condition, own, under);
          preflight(branch.body, own, under);
        }
        preflight(command.otherwise, own, under);
      } else if (command.kind === 'case') {
        words([command.subject], true);
        for (const arm of command.arms) {
          words(arm.patterns, true);
          for (const pattern of arm.patterns)
            if (unquoted(pattern).includes('[')) gap('case-class', pattern.raw);
          preflight(arm.body, own, under);
        }
      } else if (command.kind === 'subshell') preflight(command.body, false);
      else {
        words(command.assignments, true);
        for (const word of command.assignments) assignment(word);
        words(command.words);
        simple(command, own, under);
      }
    }
  }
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

function words(list: readonly Word[], patternless = false): void {
  for (const word of list) {
    const first = word.parts[0];
    if (first?.kind === 'literal' && !first.quoted && first.text.startsWith('~'))
      throw new NotImplementedError('shell.script.tilde', word.raw);
    for (const part of word.parts) {
      if (part.kind === 'substitution') preflight(part.body, false);
      else if (!patternless && part.kind === 'literal' && !part.quoted && GLOB.test(part.text))
        throw new NotImplementedError('shell.script.pathname', word.raw);
    }
  }
}

/** Pathname patterns: `*`, `?` and a bracket expression. */
export const GLOB = /[*?]|\[.*\]/u;

function simple(
  command: Extract<Command, { kind: 'simple' }>,
  top: boolean,
  redirected: boolean,
): void {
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
  const raw = command.words.map((word) => word.raw).join(' ');
  // The script's own `exec`: the program takes this process and its own descriptors.
  if (name === 'exec' && args.length && top) {
    if (redirected || command.redirects.length)
      gap('exec', `${raw}: the program would not take the redirected descriptors`);
    if (args[0] === 'node' && args[1]?.startsWith('-'))
      throw new NotImplementedError(
        'child_process.sh.exec-node-option',
        `${raw}: node options at exec`,
      );
  }
  if (name === 'export')
    for (const word of command.words.slice(index + 1))
      if (ASSIGNMENT.test(word.raw)) assignment(word);
  checkForms(name, args, command.words.length === 0 && command.redirects.length > 0, command);
}

/** Shared by preflight (literal words, `undefined` when dynamic) and the run (expanded words). */
export function checkForms(
  word: string | undefined,
  args: readonly (string | undefined)[],
  redirectOnly: boolean,
  command?: Extract<Command, { kind: 'simple' }>,
): void {
  const refuse = (feature: string): never => {
    throw new NotImplementedError(
      `shell.script.${feature}`,
      command?.words.map((w) => w.raw).join(' ') ?? `${word} ${args.join(' ')}`,
    );
  };
  if (redirectOnly) return;
  // `/usr/bin/sed` is the program `sed`.
  const name = word?.includes('/') ? (programDirName(word) ?? word) : word;
  if (name === 'exec' && args.length === 0 && command?.redirects.length) refuse('exec');
  if (name === 'exec' && args[0]?.startsWith('-')) refuse('exec');
  if (name === 'test' || name === '[') checkTest(name, args);
  else if (name === 'sed') checkSed(args);
  else if (name === 'uname') checkUname(args);
  else if (name === 'export' && (args.length === 0 || args[0]?.startsWith('-'))) refuse('export');
  else if (name === 'cd' || (name === 'pwd' && args.length)) refuse(name);
  else if (name !== undefined && UNRUNNABLE.has(name)) refuse('program');
}
