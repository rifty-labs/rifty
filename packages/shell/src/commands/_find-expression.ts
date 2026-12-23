/**
 * `find`'s command line as GNU findutils 4.10 reads it: start paths, then words → predicates (a bad
 * argument is reported here), then the tree (`,` < `-o` < `-a` < `!`). Nothing runs before both pass.
 */

import { NotImplementedError } from '@riftydev/io';
import type { FsStat } from '@riftydev/vfs';
import type { LinkResolvingFsSync } from '@riftydev/vfs/internal';
import { programDirName } from '../program-dirs.ts';
import { fnmatch, rangesBeyondAscii } from './_fnmatch.ts';
import { isWalkErrno, present, readPath, resolve, strerror } from './_shared.ts';

export type FileKind = 'f' | 'd' | 'l';

/** One visited file. */
export interface Found {
  /** As printed: the start path as given, then the names below it. */
  readonly shown: string;
  readonly name: string;
  /** Where the file system has it (a start path: as given, its last link followed if it asks). */
  readonly at: string;
  /** By its directory's list, then by `stat`. */
  kind: FileKind;
  /** Its own (a link's) stat, taken once; a vanished file throws. */
  readonly stat: () => FsStat;
}

export type Action =
  | { readonly kind: 'print' | 'print0' | 'prune' | 'quit' | 'delete' }
  | ExecAction;
export interface ExecAction {
  readonly kind: 'exec';
  /** Program and arguments; for `+` without its `{}`. */
  readonly words: readonly string[];
  /** `+`: one run with every path. */
  readonly all: boolean;
}

export type Expression =
  | { readonly kind: 'test'; readonly test: (file: Found) => boolean }
  | { readonly kind: 'not'; readonly of: Expression }
  | {
      readonly kind: 'and' | 'or' | 'list';
      readonly left: Expression;
      readonly right: Expression;
    }
  | Action;

export interface FindPlan {
  readonly paths: readonly string[];
  readonly expression: Expression;
  readonly minDepth: number;
  readonly maxDepth: number;
  /** A directory after what is in it. */
  readonly depthFirst: boolean;
}

/** What GNU find reports before it visits anything; status 1. */
export class FindUsageError extends Error {}
const fail = (message: string): never => {
  throw new FindUsageError(message);
};
const refuse = (word: string, message = `find ${word} is not implemented`): never => {
  throw new NotImplementedError(`shell.find.${word}`, message);
};

/** GNU's own words that rifty's find lacks. */
const LEFT_OUT = new Set(
  (
    '-amin -anewer -atime -cmin -cnewer -context -ctime -d -daystart -execdir -files0-from -fls -follow ' +
    '-fprint -fprint0 -fprintf -fstype -gid -group -help --help -ignore_readdir_race -ilname -inum ' +
    '-iregex -links -lname -ls -mount -nogroup -noignore_readdir_race -noleaf -nouser -nowarn -ok -okdir ' +
    '-perm -printf -readable -regex -regextype -samefile -show-control-chars -uid -used -user ' +
    '-version --version -warn -writable -xdev -xtype'
  ).split(' '),
);
/** Programs that only read. */
const READS = new Set(
  'basename cat dirname echo false grep head ls printf pwd realpath tail true wc which'.split(' '),
);
/** Whether the action may change the tree the walk is in: `-delete`, `-exec` of any other program. */
function changes(of: Action): boolean {
  if (of.kind !== 'exec') return of.kind === 'delete';
  const name = of.words[0] ?? '{}';
  return !READS.has(programDirName(name) ?? name);
}

const OPERATORS: Readonly<Record<string, 'and' | 'or' | 'list'>> = {
  '-a': 'and',
  '-and': 'and',
  '-o': 'or',
  '-or': 'or',
  ',': 'list',
};
const PRECEDENCE = { list: 1, or: 2, and: 3, not: 4 } as const;
const SIZE_UNITS: Readonly<Record<string, number>> = {
  b: 512,
  c: 1,
  w: 2,
  k: 1024,
  M: 1024 ** 2,
  G: 1024 ** 3,
};
/** ext4's, until a directory has hundreds of entries: `-size 0 -delete` takes empty files only. */
const DIRECTORY_SIZE = 4096;
const DAY = 86_400_000;
const MINUTE = 60_000;

type Token =
  | { readonly kind: 'primary'; readonly of: Expression }
  | { readonly kind: 'not' | 'open'; readonly word: string }
  /** `own`: rifty's, not a word of the command line. */
  | { readonly kind: 'close'; readonly own?: true }
  | { readonly kind: 'binary'; readonly op: 'and' | 'or' | 'list'; readonly word: string };

/** Whether `word` belongs to the expression (GNU `looks_like_expression`). */
function inExpression(word: string, leading: boolean): boolean {
  if (word.startsWith('-')) return word.length > 1;
  if (word === ')' || word === ',') return !leading;
  return word === '(' || word === '!';
}

export function parseFind(
  args: readonly string[],
  fs: LinkResolvingFsSync,
  cwd: string,
  warn: (message: string) => void,
): FindPlan {
  let i = 0;
  for (; i < args.length && /^-(?:[PHL]$|[DO]|-$)/u.test(args[i]!); i++) {
    if (args[i] === '--') {
      i++;
      break;
    }
    if (args[i] !== '-P') refuse(args[i]!.slice(0, 2));
  }
  const paths: string[] = [];
  while (i < args.length && !inExpression(args[i]!, true)) paths.push(args[i++]!);

  const now = Date.now();
  const plan = { minDepth: 0, maxDepth: Number.POSITIVE_INFINITY, depthFirst: false };
  let depthAsked = false;
  let prunes = false;
  let deletes = false;
  let acts = false;
  /** Every `-delete` and `-exec`. */
  const runs: Action[] = [];
  let ranges = false;
  const tokens: Token[] = [];
  /** The predicate or operator before a word. */
  let last = '';
  const add = (token: Token): void => {
    const before = tokens.at(-1)?.kind;
    const starts = token.kind !== 'binary' && token.kind !== 'close';
    if (starts && (before === 'primary' || before === 'close'))
      tokens.push({ kind: 'binary', op: 'and', word: '-a' });
    tokens.push(token);
  };
  const test = (of: (file: Found) => boolean) =>
    add({ kind: 'primary', of: { kind: 'test', test: of } });
  const action = (of: Action): void => {
    if (of.kind === 'prune') prunes = true;
    else if (of.kind !== 'quit') acts = true;
    if (of.kind === 'delete' || of.kind === 'exec') runs.push(of);
    add({ kind: 'primary', of });
  };

  for (; i < args.length; i++) {
    const word = args[i]!;
    if (!inExpression(word, false)) {
      fail(pathAfterExpression(word, last, fs, cwd));
    }
    last = word;
    const value = (): string => args[++i] ?? fail(`missing argument to \`${word}'`);
    const op = OPERATORS[word];
    if (op !== undefined) {
      add({ kind: 'binary', op, word });
      continue;
    }
    switch (word) {
      case '(':
        add({ kind: 'open', word });
        break;
      case ')':
        add({ kind: 'close' });
        break;
      case '!':
      case '-not':
        add({ kind: 'not', word });
        break;
      case '-name':
      case '-iname': {
        const pattern = value();
        ranges ||= rangesBeyondAscii(pattern);
        const matches = fnmatch(pattern, word === '-iname');
        test((file) => matches(file.name));
        break;
      }
      case '-path':
      case '-wholename':
      case '-ipath':
      case '-iwholename': {
        const pattern = value();
        ranges ||= rangesBeyondAscii(pattern);
        const matches = fnmatch(pattern, word.startsWith('-i'));
        // Only a start path is shown with a final `/`.
        if (pattern.endsWith('/') && !paths.some(matches))
          warn(`${word} ${pattern} will not match anything because it ends with /.`);
        test((file) => matches(file.shown));
        break;
      }
      case '-type': {
        const kinds = fileKinds(value());
        test((file) => kinds.includes(file.kind));
        break;
      }
      case '-size':
        test(sizeTest(value()));
        break;
      case '-mtime':
      case '-mmin':
        test(ageTest(word, value(), now));
        break;
      case '-newer': {
        const than = referenceTime(value(), fs, cwd);
        test((file) => (file.stat().mtime ?? 0) > than);
        break;
      }
      case '-empty':
        test((file) => {
          const { size } = file.stat();
          if (file.kind === 'd') return fs.readdirSync(file.at).length === 0;
          return size === 0 && file.kind === 'f';
        });
        break;
      case '-executable':
        test((file) => executable(file, fs));
        break;
      case '-true':
      case '-false':
        test(() => word === '-true');
        break;
      case '-depth':
        depthAsked = true;
        test(() => true);
        break;
      case '-maxdepth':
      case '-mindepth':
        plan[word === '-maxdepth' ? 'maxDepth' : 'minDepth'] = depthLimit(word, value());
        test(() => true);
        break;
      case '-print':
      case '-print0':
      case '-prune':
      case '-quit':
        action({ kind: word.slice(1) as 'print' | 'print0' | 'prune' | 'quit' });
        break;
      case '-delete':
        deletes = true;
        action({ kind: 'delete' });
        break;
      case '-exec': {
        const { exec, end } = execAction(args, i + 1);
        action(exec);
        i = end;
        break;
      }
      default:
        if (LEFT_OUT.has(word) || /^-newer[aBcmt]{2}$/u.test(word)) refuse(word);
        fail(`unknown predicate \`${word}'`);
    }
  }
  if (deletes && prunes && !depthAsked)
    fail(
      'The -delete action automatically turns on -depth, but -prune does nothing when -depth is in effect.  ' +
        'If you want to carry on anyway, just explicitly use the -depth option.',
    );
  const print: Token = { kind: 'primary', of: { kind: 'print' } };
  const whole: Token[] = acts
    ? tokens
    : tokens.length === 0
      ? [print]
      : [
          { kind: 'open', word: '(' },
          ...tokens,
          { kind: 'close', own: true },
          { kind: 'binary', op: 'and', word: '-a' },
          print,
        ];
  const expression = tree(whole);
  // What a changed tree does to the rest of the line is GNU's own order of reading it: not copied,
  // and a mistake removes a user's files.
  const change = runs.find(changes);
  if (change && runs.length > 1)
    refuse(
      `-${change.kind}`,
      `find -${change.kind}: an action that may change files with another -exec or -delete in the same line is not implemented; use one find for each`,
    );
  if (change && ranges)
    refuse(
      `-${change.kind}`,
      `find -${change.kind}: an action that may change files with a range like [а-я] in a name pattern is not implemented`,
    );
  return {
    ...plan,
    paths: paths.length === 0 ? ['.'] : paths,
    expression,
    depthFirst: depthAsked || deletes,
  };
}

/** The tree of `tokens`, read as GNU's `get_expr`; its words for each mistake. */
function tree(tokens: readonly Token[]): Expression {
  let at = 0;
  const operand = (above: string): Expression => {
    const token = tokens[at];
    if (token === undefined) return fail('invalid expression');
    at++;
    switch (token.kind) {
      case 'primary':
        return token.of;
      case 'not':
        return { kind: 'not', of: expression(PRECEDENCE.not, token.word) };
      case 'binary':
        return fail(
          `invalid expression; you have used a binary operator '${token.word}' with nothing before it.`,
        );
      case 'close':
        return fail(
          token.own
            ? `expected an expression after '${above}'`
            : `expected an expression between '${above}' and ')'`,
        );
      case 'open': {
        const next = tokens[at];
        if (next === undefined || (next.kind === 'close' && next.own))
          fail(
            `invalid expression; expected to find a ')' but didn't see one. Perhaps you need an extra predicate after '('`,
          );
        if (next!.kind === 'close') fail('invalid expression; empty parentheses are not allowed.');
        const inner = expression(0, token.word);
        if (tokens[at]?.kind !== 'close')
          fail("invalid expression; I was expecting to find a ')' somewhere but did not see one.");
        at++;
        return inner;
      }
    }
  };
  /** Up to an operator that binds no tighter than `above`. */
  const expression = (above: number, word: string): Expression => {
    let left = operand(word);
    for (let next = tokens[at]; next?.kind === 'binary'; next = tokens[at]) {
      if (PRECEDENCE[next.op] <= above) break;
      at++;
      left = { kind: next.op, left, right: expression(PRECEDENCE[next.op], next.word) };
    }
    return left;
  };
  const all = expression(0, '');
  if (at < tokens.length) fail("you have too many ')'");
  return all;
}

function pathAfterExpression(
  word: string,
  before: string,
  fs: LinkResolvingFsSync,
  cwd: string,
): string {
  const message = `paths must precede expression: \`${word}'`;
  if (word === '' || !present(fs, resolve(cwd, word))) return message;
  return `${message}\nfind: possible unquoted pattern after predicate \`${before}'?`;
}

/** `-exec`'s words from `from`; `end`: where its `;` or `+` stands. */
function execAction(args: readonly string[], from: number): { exec: ExecAction; end: number } {
  let end = from;
  let all = false;
  for (; args[end] !== ';'; end++) {
    if (args[end] === undefined) fail("missing argument to `-exec'");
    all = args[end] === '+' && end > from && args[end - 1]!.includes('{}');
    if (all) break;
  }
  if (end === from) fail("invalid argument `;' to `-exec'");
  const words = args.slice(from, end);
  if (!all) return { exec: { kind: 'exec', words, all }, end };
  if (words.filter((word) => word.includes('{}')).length > 1)
    fail('Only one instance of {} is supported with -exec ... +');
  const paths = words.pop()!;
  if (paths !== '{}')
    fail(`In '-exec ... {} +' the '{}' must appear by itself, but you specified '${paths}'`);
  return { exec: { kind: 'exec', words, all }, end };
}

function fileKinds(value: string): string {
  if (value === '') fail('Arguments to -type should contain at least one letter');
  for (let i = 0; i < value.length; i += 2) {
    const kind = value[i]!;
    // A door: Solaris only.
    if (kind === 'D') refuse('-type D');
    if (!'bcdpfls'.includes(kind)) fail(`Unknown argument to -type: ${kind}`);
    if (value.slice(0, i).includes(kind))
      fail(`Duplicate file type '${kind}' in the argument list to -type.`);
    if (i + 1 === value.length) break;
    if (value[i + 1] !== ',') fail("Must separate multiple arguments to -type using: ','");
    if (i + 2 === value.length)
      fail("Last file type in list argument to -type is missing, i.e., list is ending on: ','");
  }
  return value;
}

function depthLimit(word: string, value: string): number {
  if (!/^\d+$/u.test(value))
    fail(`Expected a positive decimal integer argument to ${word}, but got '${value}'`);
  if (Number(value) > 2_147_483_647) fail(`${value}: Numerical result out of range`);
  return Number(value);
}

/** `+N`: more than N; `-N`: less; `N`: N. */
function compared(sign: string, value: number, n: number): boolean {
  return sign === '+' ? value > n : sign === '-' ? value < n : value === n;
}

function sizeTest(value: string): (file: Found) => boolean {
  if (value === '') fail('invalid null argument to -size');
  const last = value.at(-1)!;
  const unit = /\d/u.test(last) ? 512 : SIZE_UNITS[last];
  if (unit === undefined) return fail(`invalid -size type \`${last}'`);
  const count = /^([+-]?)[\t\n\v\f\r ]*\+?(\d+)[bcwkMG]?$/u.exec(value);
  if (count === null || BigInt(count[2]!) >= 1n << 64n)
    return fail(`Invalid argument \`${value}' to -size`);
  const n = Number(count[2]);
  const bytes = (file: Found): number =>
    (file.kind === 'd' ? DIRECTORY_SIZE : file.stat().size) ?? 0;
  return (file) => compared(count[1]!, Math.ceil(bytes(file) / unit), n);
}

/** `-mtime N`: N whole days old (`-N` takes one second more, as GNU); `-mmin N`: in the Nth minute back. */
function ageTest(word: '-mtime' | '-mmin', value: string, now: number): (file: Found) => boolean {
  const number = /^([+-]?)([\t\n\v\f\r ]*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/iu.exec(value);
  if (number === null || !Number.isFinite(Number(number[2])))
    return fail(`invalid argument \`${value}' to \`${word}'`);
  const days = word === '-mtime';
  const unit = days ? DAY : MINUTE;
  const n = Number(number[2]) * unit;
  /** The ages plain `N` takes: `from` up to `to`. */
  const from = days ? n : n - unit;
  const to = from + unit;
  return (file) => {
    const age = now - (file.stat().mtime ?? 0);
    if (number[1] === '+') return age >= to;
    if (number[1] === '-') return age < (days ? from + 1000 : to);
    return age >= from && age < to;
  };
}

function referenceTime(path: string, fs: LinkResolvingFsSync, cwd: string): number {
  try {
    return fs.lstatSync(readPath(cwd, path)).mtime ?? 0;
  } catch (error) {
    if (isWalkErrno(error)) return fail(`'${path}': ${strerror(error)}`);
    throw error;
  }
}

/** `access(X_OK)`: a link's target. Every file is the guest's own: the owner's bits answer (ADR-0596). */
function executable(file: Found, fs: LinkResolvingFsSync): boolean {
  const stat = fs.statSyncOrNull(file.at);
  return stat !== null && ((stat.mode ?? (stat.isDirectory ? 0o755 : 0)) & 0o100) !== 0;
}
