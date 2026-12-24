/**
 * Which untracked paths git ignores: `.gitignore` files and `$GIT_DIR/info/exclude`, as `git help
 * gitignore` says and `git check-ignore` 2.53 answers. A file it says is ignored may be overwritten,
 * so a rule read otherwise than git reads it loses a user's file (`tests/ignore-rules.test.ts`,
 * `tests/ignore-patterns.test.ts` ask both).
 * Not read: `core.excludesFile`. Its rules are the weakest, so without it only fewer paths match.
 * `core.ignorecase` is read from `$GIT_DIR/config` alone, without its `[include]`s.
 */
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import { configEntries } from './config-text.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';

/** Every offset of `text` the pattern so far can end at, ascending → the same after one more piece. */
type Piece = (text: string, ends: readonly number[]) => readonly number[];

interface Rule {
  readonly restores: boolean;
  matches(path: string, directory: boolean): boolean;
}

interface Directory {
  readonly fold: boolean;
  /** Strongest first; undefined: the directory is ignored. */
  readonly rules: readonly Rule[] | undefined;
}

/** One character per byte. */
function byteText(data: Uint8Array | string): string {
  let text = '';
  for (const byte of typeof data === 'string' ? new TextEncoder().encode(data) : data)
    text += String.fromCharCode(byte);
  return text;
}

const lowerAscii = (text: string): string =>
  text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
const pathText = (path: string, fold: boolean): string =>
  fold ? lowerAscii(byteText(path)) : byteText(path);

const range = (first: number, last: number): number[] =>
  Array.from({ length: Math.max(0, last - first + 1) }, (_, n) => first + n);

const literal =
  (part: string): Piece =>
  (text, ends) =>
    ends.filter((at) => text.startsWith(part, at)).map((at) => at + part.length);

const oneOf =
  (bytes: ReadonlySet<number>): Piece =>
  (text, ends) =>
    ends.filter((at) => bytes.has(text.charCodeAt(at))).map((at) => at + 1);

const SLASH = 47;
const allBut = (bytes: ReadonlySet<number>): Set<number> =>
  new Set(range(0, 255).filter((byte) => byte !== SLASH && !bytes.has(byte)));

const anyByte = oneOf(allBut(new Set()));

const withinName: Piece = (text, ends) => {
  const reached: number[] = [];
  let nameEnd = -1;
  for (const at of ends) {
    if (at <= nameEnd) continue;
    const slash = text.indexOf('/', at);
    nameEnd = slash < 0 ? text.length : slash;
    for (let end = at; end <= nameEnd; end++) reached.push(end);
  }
  return reached;
};

/** Only ever follows a `/` or the start, so the first end says it all, here and in `anything`. */
const wholeDirectories: Piece = (text, [first = 0]) => {
  const reached = [first];
  for (let at = text.indexOf('/', first); at >= 0; at = text.indexOf('/', at + 1))
    reached.push(at + 1);
  return reached;
};

const anything: Piece = (text, [first = 0]) => range(first, text.length);

/** Pairs of first and last member. */
const CLASSES = new Map([
  ['alnum', '09AZaz'],
  ['alpha', 'AZaz'],
  ['blank', '  \t\t'],
  ['cntrl', '\x00\x1f\x7f\x7f'],
  ['digit', '09'],
  ['graph', '!~'],
  ['lower', 'az'],
  ['print', ' ~'],
  ['punct', '!/:@[`{~'],
  ['space', '  \t\n\r\r'],
  ['upper', 'AZ'],
  ['xdigit', '09AFaf'],
]);

const MEMBER = /\[:([^\]]*):\]|\\?(.)(?:-(?!\])\\?(.))?/sy;

/** The set whose members start at `at`, and the offset behind its `]`. */
function readSet(
  pattern: string,
  at: number,
  fold: boolean,
): { bytes: Set<number>; next: number } | undefined {
  const bytes = new Set<number>();
  let next = at;
  do {
    MEMBER.lastIndex = next;
    const member = MEMBER.exec(pattern);
    if (!member) return undefined;
    next = MEMBER.lastIndex;
    const [, className, first = '', last] = member;
    // Also the start of a range that runs backwards.
    if (first) bytes.add(first.charCodeAt(0));
    const ranges = className !== undefined ? CLASSES.get(className) : last ? first + last : '';
    if (ranges === undefined) return undefined;
    for (let n = 0; n < ranges.length; n += 2)
      for (const byte of range(ranges.charCodeAt(n), ranges.charCodeAt(n + 1))) {
        bytes.add(byte);
        // Texts are lower case then; a lone capital stays without a match.
        if (fold) bytes.add(lowerAscii(String.fromCharCode(byte)).charCodeAt(0));
      }
  } while (pattern[next] !== ']');
  bytes.delete(SLASH);
  return { bytes, next: next + 1 };
}

const TOKEN = /(\*+)|(\?)|\[([!^]?)|\\(.)|([^*?[\\]+)/sy;

/** Undefined: it can match nothing. */
function readPattern(pattern: string, fold: boolean): Piece[] | undefined {
  const pieces: Piece[] = [];
  let next = 0;
  while (next < pattern.length) {
    const nameStarts = next === 0 || pattern[next - 1] === '/';
    TOKEN.lastIndex = next;
    const token = TOKEN.exec(pattern);
    if (!token) return undefined;
    next = TOKEN.lastIndex;
    const [, stars, question, setSign, escaped, text] = token;
    if (text) pieces.push(literal(fold ? lowerAscii(text) : text));
    else if (escaped) pieces.push(literal(escaped));
    else if (question) pieces.push(anyByte);
    else if (stars) {
      const deep = stars.length > 1 && nameStarts;
      let span = withinName;
      if (deep && pattern[next] === '/') {
        span = wholeDirectories;
        next++;
      } else if (deep && (next === pattern.length || pattern.startsWith('\\/', next)))
        span = anything;
      // Twice in a row is no more than once.
      if (pieces.at(-1) !== span) pieces.push(span);
    } else {
      const set = readSet(pattern, next, fold);
      if (!set) return undefined;
      pieces.push(oneOf(setSign ? allBut(set.bytes) : set.bytes));
      next = set.next;
    }
  }
  return pieces;
}

/** Whether the pieces take all of `text` behind `from`. */
function take(pieces: readonly Piece[], text: string, from: number): boolean {
  let ends: readonly number[] = [from];
  for (const piece of pieces) {
    ends = piece(text, ends);
    if (ends.length === 0) return false;
  }
  return ends.at(-1) === text.length;
}

function trimSpaces(line: string): string {
  let end = line.length;
  while (line[end - 1] === ' ') end--;
  let escapes = false;
  for (let at = end - 1; line[at] === '\\'; at--) escapes = !escapes;
  return line.slice(0, escapes ? end + 1 : end);
}

/** `from`: length of the path, with its `/`, of the directory the file stands in. */
function readRule(line: string, from: number, fold: boolean): Rule | undefined {
  if (line.startsWith('#')) return undefined;
  let pattern = trimSpaces(line);
  const restores = pattern.startsWith('!');
  if (restores) pattern = pattern.slice(1);
  const directoryOnly = pattern.endsWith('/');
  if (directoryOnly) pattern = pattern.slice(0, -1);
  const wholePath = pattern.includes('/');
  if (pattern.startsWith('/')) pattern = pattern.slice(1);
  const pieces = readPattern(pattern, fold);
  if (!pieces?.length) return undefined;
  return {
    restores,
    matches: (path, directory) =>
      (directory || !directoryOnly) &&
      take(pieces, path, wholePath ? from : path.lastIndexOf('/') + 1),
  };
}

/** Strongest first. */
function readRules(file: string, from: number, fold: boolean): Rule[] {
  return file
    .replace(/^\xef\xbb\xbf/, '')
    .split('\n')
    .map((line) => readRule(line.replace(/\r$/, '').replace(/\0.*/s, ''), from, fold))
    .filter((rule) => rule !== undefined)
    .reverse();
}

/** `path` as bytes, in a directory that is not ignored itself. */
function ignores(rules: readonly Rule[], path: string, directory: boolean): boolean {
  const deciding = rules.find((rule) => rule.matches(path, directory));
  return deciding !== undefined && !deciding.restores;
}

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** `core.ignorecase`. A value in another form is refused, not guessed: a wrong answer loses a file. */
function foldsCase(config: string): boolean {
  let folds = false;
  for (const { section, subsection, name, value = 'true' } of configEntries(config)) {
    if (section !== 'core' || subsection !== undefined || name !== 'ignorecase') continue;
    folds = /^(true|yes|on|1)$/i.test(value);
    if (!folds && !/^(false|no|off|0|)$/i.test(value)) {
      throw new NotImplementedError('git.config.core.ignorecase', value);
    }
  }
  return folds;
}

type Repo = Readonly<{ fs: GitFs; dir: string; gitdir: string }>;

/** One operation: every file is read at most once. */
export class IgnoreRules {
  readonly #repo: Repo;
  readonly #directories = new Map<string, Promise<Directory>>();

  constructor(repo: Repo) {
    this.#repo = repo;
  }

  /** Whether git ignores the untracked `path` (relative to `dir`, `/` between names). `directory`: it is one. */
  async cover(path: string, directory: boolean): Promise<boolean> {
    const { fold, rules } = await this.#directory(parentOf(path));
    return !rules || ignores(rules, pathText(path, fold), directory);
  }

  #directory(path: string): Promise<Directory> {
    const known = this.#directories.get(path) ?? (path === '' ? this.#top() : this.#below(path));
    this.#directories.set(path, known);
    return known;
  }

  async #top(): Promise<Directory> {
    const { fs, dir, gitdir } = this.#repo;
    const config = await fs.promises
      .readFile(joinPath(gitdir, 'config'), 'utf8')
      .catch(absentOnProbe);
    const fold = foldsCase(String(config || ''));
    const exclude = await this.#rules('stat', joinPath(gitdir, 'info/exclude'), 0, fold);
    const own = await this.#rules('lstat', joinPath(dir, '.gitignore'), 0, fold);
    return { fold, rules: [...own, ...exclude] };
  }

  async #below(path: string): Promise<Directory> {
    const { fold, rules } = await this.#directory(parentOf(path));
    const text = pathText(path, fold);
    if (!rules || ignores(rules, text, true)) return { fold, rules: undefined };
    const own = await this.#rules(
      'lstat',
      joinPath(this.#repo.dir, path, '.gitignore'),
      text.length + 1,
      fold,
    );
    return { fold, rules: own.length > 0 ? [...own, ...rules] : rules };
  }

  async #rules(look: 'stat' | 'lstat', file: string, from: number, fold: boolean): Promise<Rule[]> {
    const { promises } = this.#repo.fs;
    try {
      if (!(await promises[look](file)).isFile()) return [];
      return readRules(byteText(await promises.readFile(file)), from, fold);
    } catch (error) {
      absentOnProbe(error);
      return [];
    }
  }
}
