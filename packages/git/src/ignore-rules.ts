/**
 * Which untracked paths git ignores: `.gitignore` files and `$GIT_DIR/info/exclude`, matched as git
 * 2.53 matches them. A file it says is ignored may be overwritten, so a rule read otherwise than
 * git reads it loses a user's file (`tests/ignore-rules.test.ts` compares both over random trees).
 * Not read: `core.excludesFile`. Its rules are the weakest, so without it only fewer paths match.
 * `core.ignorecase` is read from `$GIT_DIR/config` alone, without its `[include]`s.
 */
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';

/** One step of a pattern: a byte, any run inside a name, any run at all, or whole directories. */
type Step = ((byte: number) => boolean) | 'name' | 'any' | 'directories';
interface Rule {
  readonly steps: readonly Step[];
  readonly negated: boolean;
  readonly directoryOnly: boolean;
  /** Without a `/` a pattern is about the last name of a path, at any depth. */
  readonly nameOnly: boolean;
}

const SLASH = 47;
const code = (char: string): number => char.charCodeAt(0);
const upper = (byte: number): boolean => byte >= 65 && byte <= 90;
const lower = (byte: number): boolean => byte >= 97 && byte <= 122;
const digit = (byte: number): boolean => byte >= 48 && byte <= 57;
const printed = (byte: number): boolean => byte > 32 && byte < 127;
const CLASSES: Readonly<Record<string, (byte: number) => boolean>> = {
  alnum: (b) => upper(b) || lower(b) || digit(b),
  alpha: (b) => upper(b) || lower(b),
  blank: (b) => b === 32 || b === 9,
  cntrl: (b) => b < 32 || b === 127,
  digit,
  graph: printed,
  lower,
  print: (b) => b === 32 || printed(b),
  punct: (b) => printed(b) && !(upper(b) || lower(b) || digit(b)),
  space: (b) => b === 32 || b === 9 || b === 10 || b === 13,
  upper,
  xdigit: (b) => digit(b) || (b >= 65 && b <= 70) || (b >= 97 && b <= 102),
};

/** `[…]` opening at `at`; `undefined`: it does not close, or names no class, and matches nothing. */
function bracket(pattern: string, at: number, fold: boolean) {
  const tests: ((byte: number) => boolean)[] = [];
  let i = at + 1;
  const negated = pattern[i] === '!' || pattern[i] === '^';
  if (negated) i++;
  let previous: number | undefined;
  const literal = (): number | undefined => {
    if (pattern[i] === '\\') i++;
    return i < pattern.length ? code(pattern[i++] as string) : undefined;
  };
  for (let first = true; first || pattern[i] !== ']'; first = false) {
    if (i >= pattern.length) return undefined;
    if (previous !== undefined && pattern[i] === '-' && i + 1 < pattern.length) {
      if (pattern[i + 1] !== ']') {
        i++;
        const [from, to] = [previous, literal()];
        if (to === undefined) return undefined;
        tests.push(
          (b) => (b >= from && b <= to) || (fold && lower(b) && b - 32 >= from && b - 32 <= to),
        );
        previous = undefined;
        continue;
      }
    }
    if (pattern[i] === '[' && pattern[i + 1] === ':') {
      const end = pattern.indexOf(']', i + 2);
      if (end < 0) return undefined;
      if (end > i + 2 && pattern[end - 1] === ':') {
        const name = pattern.slice(i + 2, end - 1);
        const test = Object.hasOwn(CLASSES, name) ? CLASSES[name] : undefined;
        if (!test) return undefined;
        tests.push(fold && name === 'upper' ? (b) => upper(b) || lower(b) : test);
        i = end + 1;
        previous = undefined;
        continue;
      }
    }
    const byte = literal();
    if (byte === undefined) return undefined;
    tests.push((b) => b === byte);
    previous = byte;
  }
  const test = (b: number): boolean => b !== SLASH && tests.some((each) => each(b)) !== negated;
  return { test, end: i + 1 };
}

/** `undefined`: a pattern that matches nothing. */
function compile(pattern: string, fold: boolean): Step[] | undefined {
  const steps: Step[] = [];
  for (let i = 0; i < pattern.length; ) {
    const char = pattern[i] as string;
    if (char === '*') {
      const start = i;
      while (pattern[i] === '*') i++;
      const whole = start === 0 || pattern[start - 1] === '/';
      if (i - start === 1 || !whole) steps.push('name');
      else if (i === pattern.length || pattern.startsWith('\\/', i)) steps.push('any');
      else if (pattern[i] === '/') {
        // A run of them says no more than one.
        if (steps.at(-1) !== 'directories') steps.push('directories');
        i++;
      } else steps.push('name');
    } else if (char === '?') {
      steps.push((b) => b !== SLASH);
      i++;
    } else if (char === '[') {
      const set = bracket(pattern, i, fold);
      if (!set) return undefined;
      steps.push(set.test);
      i = set.end;
    } else {
      const at = char === '\\' ? i + 1 : i;
      if (at === pattern.length) return undefined;
      const byte = code(pattern[at] as string);
      // The path is in lower case already; git leaves an escaped letter as it is written.
      const own = fold && at === i && upper(byte) ? byte + 32 : byte;
      steps.push((b) => b === own);
      i = at + 1;
    }
  }
  return steps;
}

/** All of `text` by all of `steps`, in steps × bytes. */
function matches(steps: readonly Step[], text: string): boolean {
  let at = new Set<number>();
  const reach = (into: Set<number>, step: number): void => {
    into.add(step);
    if (typeof steps[step] === 'string') reach(into, step + 1);
  };
  reach(at, 0);
  for (let i = 0; i < text.length && at.size > 0; i++) {
    const byte = text.charCodeAt(i);
    const next = new Set<number>();
    for (const index of at) {
      const step = steps[index];
      if (step === undefined) continue;
      if (typeof step === 'function') {
        if (step(byte)) reach(next, index + 1);
      } else if (step === 'directories') {
        // Goes on after a `/` only.
        next.add(index);
        if (byte === SLASH) reach(next, index + 1);
      } else if (step === 'any' || byte !== SLASH) reach(next, index);
    }
    at = next;
  }
  return at.has(steps.length);
}

/** Bytes as one char each: git compares bytes, a `?` is one of them. */
const bytes = (data: Uint8Array): string => {
  let text = '';
  for (const byte of data) text += String.fromCharCode(byte);
  return text;
};
const encoder = new TextEncoder();
const lowered = (text: string): string => text.replace(/[A-Z]+/g, (part) => part.toLowerCase());

/** The last line first: it is the one that decides. */
function parse(data: Uint8Array, fold: boolean): Rule[] {
  const rules: Rule[] = [];
  for (const line of bytes(data)
    .replace(/^\xef\xbb\xbf/, '')
    .split('\n')) {
    if (line.startsWith('#')) continue;
    // Spaces at the end go, the last one after a `\` stays.
    const text = (line.replace(/\r$/, '').split('\0', 1)[0] as string).replace(
      /^((?:[^\\ ]|\\.| +(?=[^ ]))*) *$/s,
      '$1',
    );
    const negated = text.startsWith('!');
    let pattern = negated ? text.slice(1) : text;
    const directoryOnly = pattern.endsWith('/');
    if (directoryOnly) pattern = pattern.slice(0, -1);
    const nameOnly = !pattern.includes('/');
    if (pattern.startsWith('/')) pattern = pattern.slice(1);
    const steps = pattern === '' ? undefined : compile(pattern, fold);
    if (steps) rules.push({ steps, negated, directoryOnly, nameOnly });
  }
  return rules.reverse();
}

/**
 * `core.ignorecase` of a config text: the last line that sets it, in the forms people write. Another
 * form is refused, not guessed: either answer would let a file go that git keeps.
 */
function foldsCase(config: string): boolean {
  const lines = config.matchAll(/^[ \t]*(?:\[[^\n]*\])?[ \t]*ignorecase(?![\w-])(.*)$/gim);
  const set = [...lines].at(-1)?.[1];
  if (set === undefined) return false;
  const form = /^\s*(?:=\s*("?)(\w*)\1\s*)?(?:[#;].*)?$/.exec(set);
  // The name alone is `true`.
  const value = form ? (form[2] ?? 'true') : set;
  if (/^(true|yes|on|1)$/i.test(value)) return true;
  if (/^(false|no|off|0|)$/i.test(value)) return false;
  throw new NotImplementedError('git.config.core.ignorecase', value.trim());
}

/** One answer per key, asked for once. */
class Once<T> {
  private readonly known = new Map<string, Promise<T>>();
  get(key: string, ask: () => Promise<T>): Promise<T> {
    const known = this.known.get(key) ?? ask();
    this.known.set(key, known);
    return known;
  }
}

/** The rules as they stand for one operation: each file is read once. */
export class IgnoreRules {
  private readonly files = new Once<readonly Rule[]>();
  private readonly directories = new Once<boolean>();
  private readonly settings = new Once<boolean>();

  constructor(
    private readonly repo: { readonly fs: GitFs; readonly dir: string; readonly gitdir: string },
  ) {}

  /** git ignores the untracked `path`, by a rule of its own or of a directory over it. */
  async cover(path: string, directory: boolean): Promise<boolean> {
    const above = path.lastIndexOf('/');
    const parent = path.slice(0, Math.max(above, 0));
    // No rule brings back what is inside an ignored directory.
    if (above > 0 && (await this.directories.get(parent, () => this.cover(parent, true)))) {
      return true;
    }
    return this.match(path, directory);
  }

  /** The last rule that matches decides; a file deeper in the tree comes after one above it. */
  private async match(path: string, directory: boolean): Promise<boolean> {
    const { dir, gitdir } = this.repo;
    const text = bytes(encoder.encode(path));
    const names = ((await this.folds()) ? lowered(text) : text).split('/');
    const verdict = (rules: readonly Rule[], depth: number): boolean | undefined => {
      const [name, rest] = [names.at(-1) as string, names.slice(depth).join('/')];
      const rule = rules.find(
        ({ steps, nameOnly, directoryOnly }) =>
          (directory || !directoryOnly) && matches(steps, nameOnly ? name : rest),
      );
      return rule && !rule.negated;
    };
    for (let depth = names.length - 1; depth >= 0; depth--) {
      const file = joinPath(dir, ...path.split('/').slice(0, depth), '.gitignore');
      const found = verdict(await this.read(file, 'lstat'), depth);
      if (found !== undefined) return found;
    }
    return verdict(await this.read(joinPath(gitdir, 'info/exclude'), 'stat'), 0) ?? false;
  }

  /** `lstat`: a link in the worktree is content, never a source of rules. */
  private read(path: string, look: 'lstat' | 'stat'): Promise<readonly Rule[]> {
    return this.files.get(path, async () => {
      const io = this.repo.fs.promises;
      const stat = await io[look](path).catch(absentOnProbe);
      if (!stat || !stat.isFile()) return [];
      return parse((await io.readFile(path)) as Uint8Array, await this.folds());
    });
  }

  private folds(): Promise<boolean> {
    return this.settings.get('core.ignorecase', async () => {
      const config = joinPath(this.repo.gitdir, 'config');
      const text = await this.repo.fs.promises.readFile(config, 'utf8').catch(absentOnProbe);
      return foldsCase(String(text || ''));
    });
  }
}
