/**
 * Which untracked paths git ignores: `.gitignore` files and `$GIT_DIR/info/exclude`, as `git help
 * gitignore` says and `git check-ignore` 2.53 answers. A file it says is ignored may be overwritten,
 * so a rule read otherwise than git reads it loses a user's file (`tests/ignore-rules.test.ts`,
 * `tests/ignore-patterns.test.ts` ask both).
 * Not read: `core.excludesFile`. Its rules are the weakest, so without it only fewer paths match.
 * A rule file that is there and cannot be read is an error; git goes on without it, and overwrites.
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
  /** Of every `.gitignore` down to here, strongest first; undefined: the directory is ignored. */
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

/** A bit for each byte value: small and quick to make, 20,000 in one pattern too. */
const emptySet = () => new Uint8Array(32);
const has = (set: Uint8Array, byte: number): boolean =>
  ((set[byte >> 3] ?? 0) & (1 << (byte & 7))) !== 0;
function addRange(set: Uint8Array, first: number, last: number): void {
  for (let byte = first; byte <= last; byte++)
    set[byte >> 3] = (set[byte >> 3] ?? 0) | (1 << (byte & 7));
}

const oneOf =
  (members: Uint8Array, negated: boolean): Piece =>
  (text, ends) =>
    ends
      .filter(
        (at) =>
          at < text.length && text[at] !== '/' && has(members, text.charCodeAt(at)) !== negated,
      )
      .map((at) => at + 1);

const anyByte = oneOf(emptySet(), true);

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
): { members: Uint8Array; next: number } | undefined {
  const members = emptySet();
  let next = at;
  do {
    MEMBER.lastIndex = next;
    const member = MEMBER.exec(pattern);
    if (!member) return undefined;
    next = MEMBER.lastIndex;
    const [, className, first = '', last] = member;
    // Also the start of a range that runs backwards.
    if (first) addRange(members, first.charCodeAt(0), first.charCodeAt(0));
    const ranges = className !== undefined ? CLASSES.get(className) : last ? first + last : '';
    if (ranges === undefined) return undefined;
    for (let n = 0; n < ranges.length; n += 2) {
      const from = ranges.charCodeAt(n);
      const to = ranges.charCodeAt(n + 1);
      addRange(members, from, to);
      // Texts are lower case then; a lone capital stays without a match.
      if (fold) addRange(members, Math.max(from, 65) + 32, Math.min(to, 90) + 32);
    }
  } while (pattern[next] !== ']');
  return { members, next: next + 1 };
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
      pieces.push(oneOf(set.members, setSign !== ''));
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
  #exclude: Promise<Rule[]> | undefined;

  constructor(repo: Repo) {
    this.#repo = repo;
  }

  /** Whether git ignores the untracked `path` (relative to `dir`, `/` between names). `directory`: it is one. */
  async cover(path: string, directory: boolean): Promise<boolean> {
    const { fold, rules } = await this.#directory(parentOf(path));
    return !rules || (await this.#ignores(rules, pathText(path, fold), directory, fold));
  }

  /** `text`: a path in a directory that is not ignored itself. */
  async #ignores(
    rules: readonly Rule[],
    text: string,
    directory: boolean,
    fold: boolean,
  ): Promise<boolean> {
    const matching = (rule: Rule) => rule.matches(text, directory);
    let deciding = rules.find(matching);
    if (!deciding) {
      this.#exclude ??= this.#rules('stat', joinPath(this.#repo.gitdir, 'info/exclude'), 0, fold);
      deciding = (await this.#exclude).find(matching);
    }
    return deciding !== undefined && !deciding.restores;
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
    const fold = foldsCase(String(config || '') + (fs.commandConfig ?? ''));
    return { fold, rules: await this.#rules('lstat', joinPath(dir, '.gitignore'), 0, fold) };
  }

  async #below(path: string): Promise<Directory> {
    const { fold, rules } = await this.#directory(parentOf(path));
    const text = pathText(path, fold);
    if (!rules || (await this.#ignores(rules, text, true, fold))) return { fold, rules: undefined };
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
    const found = await promises[look](file).catch(absentOnProbe);
    if (!found || !found.isFile()) return [];
    return readRules(byteText(await promises.readFile(file)), from, fold);
  }
}
