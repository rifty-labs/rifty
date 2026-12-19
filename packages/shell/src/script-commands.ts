/**
 * What a sh file runs (ADR-0618): the table of admitted commands, each a check
 * of its forms over operand alphabets on the exact words — in preflight when
 * every word is literal, else when reached. Outside the table: refused by name.
 * script-exec-dash.test.ts draws operands and forms through these same checks.
 */
import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { DASH_SH_BUILTINS, SHELL_RUN_PROGRAM_NAMES } from './command-names.ts';
import { programDirName, reach } from './program-dirs.ts';
import { type Command, type Program, type Word, parseScript } from './script-syntax.ts';
import { parseShInvocation } from './sh-invocation.ts';
import type { StdinReader, Writer } from './types.ts';

type Words = readonly string[];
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
const show = (name: string, args: Words): string => [name, ...args].join(' ');

/** dash's builtins and reserved words: `command -v` prints the name (measured). */
export const DASH_BUILTINS = DASH_SH_BUILTINS;
export const KEYWORDS: ReadonlySet<string> = new Set(
  '! { } case do done elif else esac fi for if in then until while'.split(' '),
);
/** The programs rifty's machine has in `/bin` and `/usr/bin`. */
export const PROGRAMS: ReadonlySet<string> = new Set([
  ...SHELL_RUN_PROGRAM_NAMES,
  ...'node sh sed uname dirname test [ kill ps'.split(' '),
]);

/** Operand alphabets. `command -v`: a plain name. */
const NAME = /^[A-Za-z_][\w.-]*$/u;
/** `exit`: a status 0–255, decimal. */
const status = (word: string): boolean => /^\d+$/u.test(word) && Number(word) <= 255;
/** `-eq`…: short decimals (dash's intmax_t and a double agree). */
const NUMBER = /^-?\d{1,15}$/u;
/** sed's delimiter and text: printable ASCII without GNU BRE or replacement meaning. */
const SED_DELIMITER = /^[!-~]$/u;
const SED_TEXT = /^[ -~]$/u;
export const SED_SPECIAL = '.*[]^$\\&';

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

/** Each admitted command and the check of its exact words. */
export const COMMANDS: Readonly<Record<string, (args: Words, use: Use) => void>> = {
  ':': () => {},
  true: () => {},
  false: () => {},
  // dash's escapes and their bytes: outside.
  echo: (args) => {
    if (args.some((w) => w.includes('\\'))) gap('echo', show('echo', args));
  },
  exit: (args) => {
    if (args.length > 1 || (args[0] !== undefined && !status(args[0])))
      gap('exit', show('exit', args));
  },
  export: (args) => {
    if (args.length === 0 || args.some((w) => !/^[a-zA-Z_]\w*(=|$)/u.test(w)))
      gap('export', show('export', args));
    if (args.some((w) => /^IFS(=|$)/u.test(w))) gap('ifs', show('export', args));
  },
  command: (args) => {
    if (args.length !== 2 || args[0] !== '-v' || !NAME.test(args[1]!))
      gap('command', show('command', args));
  },
  test: (args) => void testForm('test', args),
  '[': (args) => void testForm('[', args),
  dirname: (args) => {
    if (args.length !== 1 || args[0]!.startsWith('-')) gap('dirname', show('dirname', args));
  },
  uname: (args) => {
    if (args.length > 1 || (args[0] !== undefined && args[0] !== '-s'))
      gap('uname', show('uname', args));
  },
  sed: (args, use) => {
    if (!use.piped) gap('sed', `${show('sed', args)}: reads the process's stdin`);
    sedScript(args);
  },
  exec: (args, use) => {
    if (args.length === 0) {
      if (use.own) gap('exec', 'exec with redirects: this process keeps them');
      return;
    }
    if (!use.top || use.redirected)
      gap(
        'exec',
        `${show('exec', args)}: only the script's own shell, its descriptors unredirected`,
      );
    const [target, ...rest] = args as [string, ...string[]];
    if (target.startsWith('-')) gap('exec', show('exec', args));
    checkExecForm(target.slice(target.lastIndexOf('/') + 1), rest, args);
  },
};

/** Other programs are refused when reached (launchers name `cygpath` in dead branches). */
export function checkCommand(name: string, args: Words, use: Use, reached: boolean): void {
  if (Object.hasOwn(COMMANDS, name)) COMMANDS[name]!(args, use);
  else if (DASH_BUILTINS.has(name)) gap('builtin', show(name, args));
  else if (reached)
    gap(
      'external-command',
      `${show(name, args)}: a script runs dash's builtins and hands off with exec`,
    );
}

/** `exec node` without options, `exec sh` on a file; `name`: the target's name (spelled, then as reached). */
export function checkExecForm(name: string, rest: Words, args: Words): void {
  if (name === 'node' && rest[0]?.startsWith('-'))
    throw new NotImplementedError('child_process.sh.exec-node-option', show('exec', args));
  if (name === 'sh' && parseShInvocation(rest).kind !== 'file') gap('exec', show('exec', args));
}

/** POSIX `test` with ≤4 words: `s`, `op s`, `s op s`, after one `!` (dash parts from POSIX past that). */
function testForm(name: string, words: Words): { negate: boolean; args: Words } {
  const all = name === '[' ? words.slice(0, -1) : words;
  const negate = !form(all) && all[0] === '!' && form(all.slice(1));
  const args = negate ? all.slice(1) : all;
  const numeric = args.length === 3 && args[1] !== '=' && args[1] !== '!=';
  if (
    (name === '[' && words.at(-1) !== ']') ||
    !(negate || form(all)) ||
    (numeric && !(NUMBER.test(args[0]!) && NUMBER.test(args[2]!)))
  )
    gap('test', show(name, words));
  return { negate, args };
}

function form(args: Words): boolean {
  if (args.length <= 1) return true;
  if (args.length === 2) return TEST_UNARY.has(args[0]!);
  return args.length === 3 && Object.hasOwn(TEST_BINARY, args[1]!);
}

/** `test` on a checked form, against the file system. */
export function runTest(name: string, words: Words, fs: FsSync, cwd: string): number {
  const { negate, args } = testForm(name, words);
  let result: boolean;
  if (args.length <= 1) result = (args[0] ?? '') !== '';
  else if (args.length === 2) result = unary(args[0]!, args[1]!, fs, cwd);
  else {
    const [left, op, right] = args as [string, string, string];
    result =
      op === '=' || op === '!='
        ? TEST_BINARY[op]!(left === right ? 0 : 1, 0)
        : TEST_BINARY[op]!(Number(left), Number(right));
  }
  return result !== negate ? 0 : 1;
}

function unary(op: string, operand: string, fs: FsSync, cwd: string): boolean {
  if (op === '-z') return operand === '';
  if (op === '-n') return operand !== '';
  // What open/execve reach (program-dirs.ts): this machine's programs are files, as `command -v` finds them.
  const reached = reach(fs, cwd, operand);
  const name = reached.kind === 'missing' && reached.path && programDirName(reached.path);
  if (name && PROGRAMS.has(name)) return op !== '-d';
  if (reached.kind === 'missing') return false;
  if (op === '-f') return reached.kind === 'file';
  if (op === '-d') return reached.kind === 'dir';
  // A directory's size is its filesystem's (ext4 4096, an empty btrfs one 0).
  if (op === '-s')
    return reached.kind === 'file' ? (reached.stat?.size ?? 0) > 0 : gap('test', `-s ${operand}`);
  if (op === '-x') {
    // A machine dir the file system lacks is searchable; rifty has no users: whose bits apply is
    // known only when the three agree.
    const mode = (reached.kind === 'dir' ? fs.statSyncOrNull(reached.path) : reached.stat)?.mode;
    const bits = (mode ?? (reached.kind === 'dir' ? 0o755 : 0)) & 0o111;
    if (bits !== 0 && bits !== 0o111) gap('test', `-x ${operand}: mode ${mode?.toString(8)}`);
    return bits !== 0;
  }
  return true;
}

/** GNU `sed [-e] s<d>text<d>text<d>[g]`: literal ASCII text, only the delimiter and `\` escaped. */
function sedScript(args: Words): { from: string; to: string; global: boolean } {
  const refuse = (): never => gap('sed', show('sed', args));
  const script = args[0] === '-e' ? args[1] : args[0];
  if (script === undefined || args.length !== (args[0] === '-e' ? 2 : 1)) refuse();
  const delimiter = script![1] ?? '';
  if (script![0] !== 's' || !SED_DELIMITER.test(delimiter) || SED_SPECIAL.includes(delimiter))
    refuse();
  const pieces: string[] = [];
  let piece = '';
  for (let i = 2; i < script!.length; i++) {
    const c = script![i]!;
    if (c === '\\' && (script![i + 1] === delimiter || script![i + 1] === '\\'))
      piece += script![++i];
    else if (c === delimiter) {
      pieces.push(piece);
      piece = '';
    } else if (!SED_TEXT.test(c) || SED_SPECIAL.includes(c)) refuse();
    else piece += c;
  }
  pieces.push(piece);
  const [from, to, flags] = pieces;
  if (pieces.length !== 3 || !from || (flags !== '' && flags !== 'g')) refuse();
  return { from: from!, to: to!, global: flags === 'g' };
}

/** One checked substitution over each line of stdin (a pipe or `/dev/null`: it ends). */
export async function runSed(args: Words, stdin: StdinReader, stdout: Writer) {
  const { from, to, global } = sedScript(args);
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  let text = '';
  for (let chunk = await stdin.read(); chunk; chunk = await stdin.read())
    text += decoder.decode(chunk, { stream: true });
  const lines = (text + decoder.decode()).split('\n');
  const last = lines.pop()!;
  const edit = (line: string): string => line[global ? 'replaceAll' : 'replace'](from, () => to);
  for (const line of lines) stdout.write(`${edit(line)}\n`);
  if (last) stdout.write(edit(last));
  return 0;
}

/** dash's echo on checked words (no `\`): a first `-n` drops the newline. */
export function dashEcho(args: Words): string {
  return args[0] === '-n' ? args.slice(1).join(' ') : `${args.join(' ')}\n`;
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

/** A `name=` word: an assignment (to the shell, or as `export`'s operand). */
export const ASSIGNMENT = /^[a-zA-Z_]\w*=/u;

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
          // Literal ASCII with `*` and `?` (dash matches bytes).
          for (const pattern of arm.patterns)
            if (
              !pattern.parts.every(
                (p) =>
                  p.kind === 'literal' &&
                  /^[ -~]*$/u.test(p.text) &&
                  (p.quoted || !/[[\\]/u.test(p.text)),
              )
            )
              gap('case-pattern', pattern.raw);
          preflight(arm.body, use);
        }
      } else if (command.kind === 'subshell') preflight(command.body, { ...use, top: false });
      else simple(command, stage, use);
    }
  }
}

function simple(command: Extract<Command, { kind: 'simple' }>, stage: Use, use: Use): void {
  // dash expands a command's assignments with its redirects in force: outside.
  if (command.assignments.length > 0 && command.redirects.length > 0)
    gap('redirect', `${command.assignments[0]!.raw} … ${command.redirects.length} redirect(s)`);
  words(command.assignments, stage, true);
  for (const word of command.assignments) assignment(word);
  // dash's `export` takes its `name=value` operands as assignments: not globbed.
  const declares = command.words[0] !== undefined && literal(command.words[0]) === 'export';
  for (const [index, word] of command.words.entries()) {
    const operand = declares && index > 0 && ASSIGNMENT.test(word.raw);
    words([word], stage, operand);
    if (operand) assignment(word);
  }
  const [name, ...args] = command.words.map(literal);
  if (name === undefined) return;
  if (args.every((w) => w !== undefined)) checkCommand(name, args as string[], use, false);
  // exec's place and a literal target's form are known before the run; an unknown word stands as a plain one.
  else if (name === 'exec' && command.words.slice(1).some(single))
    COMMANDS.exec!(
      args.map((w) => w ?? 'x'),
      use,
    );
  else if (!Object.hasOwn(COMMANDS, name) && DASH_BUILTINS.has(name))
    gap('builtin', show(name, ['…']));
}

/** Exactly one field: no unquoted expansion, no `"$@"`. */
const single = (word: Word): boolean =>
  word.parts.every(
    (p) => p.kind === 'literal' || (p.quoted && !(p.kind === 'parameter' && p.name === '@')),
  );

/** An assignment rifty runs as dash: not `IFS` (rifty splits on the default only), no `~` dash would expand. */
export function assignment(word: Word): void {
  if (word.raw.startsWith('IFS=')) gap('ifs', word.raw);
  // dash: a `~` right after the first `=`, or after a `:`.
  word.parts.forEach((part, i) => {
    if (
      part.kind === 'literal' &&
      !part.quoted &&
      (i === 0 ? /^[^=]*=~|:~/u : /:~/u).test(part.text)
    )
      gap('tilde', word.raw);
  });
}

/** Substitutions run in a subshell with the stdin the words see; pathname patterns are outside. */
function words(list: readonly Word[], at: Use, patternless = false): void {
  for (const word of list) {
    const first = word.parts[0];
    if (first?.kind === 'literal' && !first.quoted && first.text.startsWith('~'))
      gap('tilde', word.raw);
    let unquoted = '';
    for (const part of word.parts) {
      if (part.kind === 'substitution') preflight(part.body, { ...at, top: false });
      else if (part.kind === 'literal' && !part.quoted) unquoted += part.text;
    }
    // A bracket in any unquoted part (`[$x]1`): dash may glob the whole word; a lone `[` it never does.
    if (!patternless && (/[*?]/u.test(unquoted) || (unquoted.includes('[') && word.raw !== '[')))
      gap('pathname', word.raw);
  }
}
