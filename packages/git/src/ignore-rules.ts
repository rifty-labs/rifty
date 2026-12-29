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
import { byteText, pathText, readPattern, take } from './wildmatch.ts';

interface Rule {
  readonly restores: boolean;
  matches(path: string, directory: boolean): boolean;
}

interface Directory {
  readonly fold: boolean;
  /** Of every `.gitignore` down to here, strongest first; undefined: the directory is ignored. */
  readonly rules: readonly Rule[] | undefined;
}

function trimSpaces(line: string): string {
  let end = line.length;
  while (line[end - 1] === ' ') end--;
  let escapes = false;
  for (let at = end - 1; line[at] === '\\'; at--) escapes = !escapes;
  return line.slice(0, escapes ? end + 1 : end);
}

/** `from`: length of the path, with its `/`, of the directory the file of the rules stands in. */
function readName(
  pattern: string,
  from: number,
  fold: boolean,
): ((path: string) => boolean) | undefined {
  const wholePath = pattern.includes('/');
  const pieces = readPattern(pattern.replace(/^\//, ''), fold);
  if (!pieces?.length) return undefined;
  return (path) => take(pieces, path, wholePath ? from : path.lastIndexOf('/') + 1);
}

/** A pattern of the `.gitattributes` in `dir` ('' or with a `/` at its end), for paths of files below it.
 * One that begins with `!` or names a directory takes none. */
export function attributePattern(
  pattern: string | Uint8Array,
  dir: string,
  fold: boolean,
): ((path: string) => boolean) | undefined {
  const text = byteText(pattern);
  if (text.startsWith('!') || text.endsWith('/')) return undefined;
  const matches = readName(text, byteText(dir).length, fold);
  return matches && ((path) => matches(pathText(path, fold)));
}

function readRule(line: string, from: number, fold: boolean): Rule | undefined {
  if (line.startsWith('#')) return undefined;
  let pattern = trimSpaces(line);
  const restores = pattern.startsWith('!');
  if (restores) pattern = pattern.slice(1);
  const directoryOnly = pattern.endsWith('/');
  if (directoryOnly) pattern = pattern.slice(0, -1);
  const matches = readName(pattern, from, fold);
  if (!matches) return undefined;
  return {
    restores,
    matches: (path, directory) => (directory || !directoryOnly) && matches(path),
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
