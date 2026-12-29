/**
 * `find`'s command line as GNU findutils 4.10 reads it: start paths, then words → predicates (a bad
 * argument is reported here), then the tree (`,` < `-o` < `-a` < `!`). Nothing runs before both pass.
 */

import { NotImplementedError } from '@riftydev/io';
import { dateNow } from '@riftydev/io/internal';
import type { FsStat } from '@riftydev/vfs';
import type { LinkResolvingFsSync } from '@riftydev/vfs/internal';
import { type Expression, FindUsageError, type Token, expressionOf } from './_find-tree.ts';
import { fnmatch } from './_fnmatch.ts';
import { isWalkErrno, present, readPath, resolve, strerror } from './_shared.ts';

export type FileKind = 'f' | 'd' | 'l';

/** One visited file. */
export interface Found {
  /** As printed: the start path as given, then the names below it. */
  readonly shown: string;
  readonly name: string;
  /** Where the file system has it (a start path: as given, its last link followed if it asks). */
  readonly at: string;
  readonly kind: FileKind;
  /** Its own (a link's) stat, taken once; a vanished file throws. */
  readonly stat: () => FsStat;
}

export type Action = { readonly kind: 'print' | 'print0' | 'prune' | 'quit' } | ExecAction;
export interface ExecAction {
  readonly kind: 'exec';
  /** Program and arguments; for `+` without its `{}`. */
  readonly words: readonly string[];
  /** `+`: one run with every path. */
  readonly all: boolean;
}

type Primary = { readonly kind: 'test'; readonly test: (file: Found) => boolean } | Action;
export type FindExpression = Expression<Primary>;

export interface FindPlan {
  readonly paths: readonly string[];
  readonly expression: FindExpression;
  readonly minDepth: number;
  readonly maxDepth: number;
  /** A directory after what is in it. */
  readonly depthFirst: boolean;
}

const fail = (message: string): never => {
  throw new FindUsageError(message);
};
const refuse = (word: string, more = ''): never => {
  throw new NotImplementedError(`shell.find.${word}`, `find ${word} is not implemented${more}`);
};
export const byHand = (program: string): string =>
  `to change files, give the paths to the program: find … -print0 | xargs -0r ${program}`;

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
const OPERATORS: Readonly<Record<string, 'and' | 'or' | 'list'>> = {
  '-a': 'and',
  '-and': 'and',
  '-o': 'or',
  '-or': 'or',
  ',': 'list',
};
const SIZE_UNITS: Readonly<Record<string, number>> = {
  b: 512,
  c: 1,
  w: 2,
  k: 1024,
  M: 1024 ** 2,
  G: 1024 ** 3,
};
/** ext4's, until a directory has hundreds of entries: `-size 0` takes empty files only. */
const DIRECTORY_SIZE = 4096;
const DAY = 86_400_000;
const MINUTE = 60_000;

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

  const now = dateNow();
  const plan = { minDepth: 0, maxDepth: Number.POSITIVE_INFINITY, depthFirst: false };
  let depthAsked = false;
  let acts = false;
  const tokens: Token<Primary>[] = [];
  /** The predicate or operator before a word. */
  let last = '';
  const test = (of: (file: Found) => boolean) =>
    tokens.push({ kind: 'primary', of: { kind: 'test', test: of } });
  const action = (of: Action): void => {
    if (of.kind !== 'prune' && of.kind !== 'quit') acts = true;
    tokens.push({ kind: 'primary', of });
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
      tokens.push({ kind: op, word });
      continue;
    }
    switch (word) {
      case '(':
        tokens.push({ kind: 'open', word });
        break;
      case ')':
        tokens.push({ kind: 'close' });
        break;
      case '!':
      case '-not':
        tokens.push({ kind: 'not', word });
        break;
      case '-name':
      case '-iname': {
        const matches = fnmatch(value(), word === '-iname');
        test((file) => matches(file.name));
        break;
      }
      case '-path':
      case '-wholename':
      case '-ipath':
      case '-iwholename': {
        const pattern = value();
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
          if (file.kind === 'd') return fs.readdirSync(file.at).length === 0;
          return file.stat().size === 0 && file.kind === 'f';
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
      case '-exec': {
        const { exec, end } = execAction(args, i + 1);
        action(exec);
        i = end;
        break;
      }
      case '-delete':
        refuse(word, `; ${byHand('rm')}`);
        break;
      default:
        if (LEFT_OUT.has(word) || /^-newer[aBcmt]{2}$/u.test(word)) refuse(word);
        fail(`unknown predicate \`${word}'`);
    }
  }
  return {
    ...plan,
    paths: paths.length === 0 ? ['.'] : paths,
    expression: expressionOf(tokens, acts ? undefined : { kind: 'print' }),
    depthFirst: depthAsked,
  };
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
