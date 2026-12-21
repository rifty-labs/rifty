/**
 * POSIX-style path utilities for VFS. We don't depend on Node's `path` so this
 * works untouched inside Workers / browsers / Node.
 *
 * String/array methods are captured at load so guest overrides of
 * `String.prototype.slice` / `split` / `startsWith` cannot smuggle non-string
 * entry names into VFS directories (ADR-0626).
 */
import { VfsError } from './errors.ts';

const { apply } = Reflect;
const uncurry =
  <T, A extends unknown[], R>(fn: (this: T, ...args: A) => R) =>
  (self: T, ...args: A): R =>
    apply(fn, self, args);
const strStartsWith = uncurry(String.prototype.startsWith);
const strEndsWith = uncurry(String.prototype.endsWith);
const strIncludes = uncurry(String.prototype.includes);
const strSlice = uncurry(String.prototype.slice);
const strSplit = uncurry(String.prototype.split as (this: string, separator: string) => string[]);
const strLastIndexOf = uncurry(String.prototype.lastIndexOf);
const arrayJoin = uncurry(Array.prototype.join);
const arrayPush = uncurry(Array.prototype.push as (this: string[], item: string) => number);
const arrayPop = uncurry(Array.prototype.pop as (this: string[]) => string | undefined);
const NativeTypeError = TypeError;

function assertString(p: string): void {
  if (typeof p !== 'string') throw new NativeTypeError('VFS path must be a string');
}

export function isAbsolute(p: string): boolean {
  assertString(p);
  return strStartsWith(p, '/');
}

export function normalizePath(p: string): string {
  assertString(p);
  if (p === '' || p === '.') return '/';
  // Fast path (#10, perf audit 2026-06-05): an already-normalized ABSOLUTE
  // path is returned untouched — no split/stack alloc. Absolute-only by
  // design; relative inputs fall through to the slow path unchanged.
  if (p === '/') return '/';
  if (strStartsWith(p, '/') && !strEndsWith(p, '/') && !strIncludes(p, '//')) {
    let dotted = false;
    const parts = strSplit(strSlice(p, 1), '/');
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      if (seg === '.' || seg === '..') {
        dotted = true;
        break;
      }
    }
    if (!dotted) return p;
  }
  const absolute = strStartsWith(p, '/');
  const parts = strSplit(p, '/');
  const stack: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === undefined || part === '' || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        arrayPop(stack);
      } else if (!absolute) {
        arrayPush(stack, '..');
      }
      continue;
    }
    arrayPush(stack, part);
  }
  const joined = arrayJoin(stack, '/');
  if (absolute) return `/${joined}`;
  return joined === '' ? '.' : joined;
}

/**
 * Absolute `p` for a link view to walk (ADR-0596): `.`/empty parts and a `..` at the root dropped,
 * a `..` after a name kept — collapsing it lexically would skip a link that name may be (Linux
 * takes it physically). Without such a `..`: {@link normalizePath}. A final `.` goes: what the
 * path asks for is {@link askedPath}'s.
 */
export function walkPath(p: string): string {
  assertString(p);
  if (!strIncludes(p, '..')) return normalizePath(p);
  const kept: string[] = [];
  let dotDot = false;
  const parts = strSplit(p, '/');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === undefined || part === '' || part === '.') continue;
    if (part === '..') {
      if (kept.length === 0) continue;
      dotDot = true;
    }
    arrayPush(kept, part);
  }
  return dotDot ? `/${arrayJoin(kept, '/')}` : normalizePath(p);
}

/**
 * What a path asks for, read from the string a caller was given as Linux's walk reads it
 * (path_resolution(7)) — the one reading every consumer takes (no consumer cuts a path). The
 * links on it are the view's walk ({@link LinkResolvingFsSync}); this names what it walks.
 */
export interface AskedPath {
  /**
   * The final entry, absolute: `.` and empty parts and a `..` at the root gone, a `..` after a
   * name kept (taken physically), a final `.` kept (`/x/.`: the directory `x` names, it must be
   * one). What a create or a remove names.
   */
  readonly entry: string;
  /**
   * What a lookup walks: {@link entry}, `/.` added when {@link slashed} — the final name a
   * directory, its link followed, by every call (`lstat`, `O_NOFOLLOW` too).
   */
  readonly path: string;
  /**
   * A `/` after the final name (not after `.`/`..`, not the root): the name asked as a directory.
   * A create of it is `EISDIR` once its directory's walk holds; what a remove does is its syscall's.
   */
  readonly slashed: boolean;
  /**
   * The final component as the walk types it: `''` the root (`/`, `//`), `.`, `..` (a `..` at the
   * root too: `/..`), else the name. A syscall's own answer for a non-name (`rmdir('/.')`: `EINVAL`)
   * reads it here; {@link entry} keeps no `..` at the root.
   */
  readonly name: string;
}

/**
 * {@link AskedPath} of `raw`, a relative one anchored at `cwd` (absolute). The empty path names
 * nothing: `ENOENT` (path_resolution(7)), for every call. No RegExp, no string method a guest may
 * replace beyond those the kit already reads paths with.
 */
export function askedPath(raw: string, cwd: string): AskedPath {
  assertString(raw);
  assertString(cwd);
  if (raw === '') throw new VfsError('ENOENT', raw);
  const absolute = strStartsWith(raw, '/') ? raw : `${cwd}/${raw}`;
  let end = absolute.length;
  while (end > 1 && absolute[end - 1] === '/') end--;
  let cut = end - 1;
  while (cut >= 0 && absolute[cut] !== '/') cut--;
  const last = strSlice(absolute, cut + 1, end);
  const walked = walkPath(absolute);
  const entry = last === '.' && walked !== '/' ? `${walked}/.` : walked;
  const slashed = end < absolute.length && last !== '' && last !== '.' && last !== '..';
  return { entry, path: slashed ? `${entry}/.` : entry, slashed, name: last };
}

export function joinPath(...segments: string[]): string {
  if (segments.length === 0) return '.';
  const filtered: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (typeof s === 'string' && s.length > 0) arrayPush(filtered, s);
  }
  if (filtered.length === 0) return '.';
  const first = filtered[0] ?? '';
  const absolute = strStartsWith(first, '/');
  // `normalizePath` drops the empty parts a `//` makes (no RegExp: a guest may replace its methods).
  const normalized = normalizePath(arrayJoin(filtered, '/'));
  if (absolute && !strStartsWith(normalized, '/')) return `/${normalized}`;
  return normalized;
}

export function dirname(p: string): string {
  const normalized = normalizePath(p);
  if (normalized === '/') return '/';
  const idx = strLastIndexOf(normalized, '/');
  if (idx === -1) return '.';
  if (idx === 0) return '/';
  return strSlice(normalized, 0, idx);
}

export function basename(p: string, ext?: string): string {
  const normalized = normalizePath(p);
  if (normalized === '/') return '';
  const idx = strLastIndexOf(normalized, '/');
  const tail = idx === -1 ? normalized : strSlice(normalized, idx + 1);
  if (ext !== undefined && strEndsWith(tail, ext) && tail !== ext) {
    return strSlice(tail, 0, tail.length - ext.length);
  }
  return tail;
}

/**
 * Like {@link dirname} but skips the internal `normalizePath` pass.
 * **Precondition:** `p` MUST already be a normalized absolute path (the output
 * of {@link normalizePath}/{@link normalizeAbsolute}). Internal-only fast path
 * (#10, perf audit 2026-06-05) — NOT exported; UNSAFE on un-normalized input.
 */
export function dirnameNormalized(p: string): string {
  assertString(p);
  if (p === '/') return '/';
  const idx = strLastIndexOf(p, '/');
  if (idx === -1) return '.';
  if (idx === 0) return '/';
  return strSlice(p, 0, idx);
}

/**
 * Like {@link basename} but skips the internal `normalizePath` pass.
 * **Precondition:** `p` MUST already be a normalized absolute path. Internal-only
 * fast path (#10, perf audit 2026-06-05) — NOT exported; UNSAFE on un-normalized input.
 */
export function basenameNormalized(p: string, ext?: string): string {
  assertString(p);
  if (p === '/') return '';
  const idx = strLastIndexOf(p, '/');
  const tail = idx === -1 ? p : strSlice(p, idx + 1);
  if (ext !== undefined && strEndsWith(tail, ext) && tail !== ext) {
    return strSlice(tail, 0, tail.length - ext.length);
  }
  return tail;
}

export function extname(p: string): string {
  const base = basename(p);
  const idx = strLastIndexOf(base, '.');
  if (idx <= 0) return '';
  return strSlice(base, idx);
}

/**
 * Split a normalised absolute path into its segments. `'/'` -> `[]`,
 * `'/a/b'` -> `['a', 'b']`. Used by backends that store dirs as a tree.
 */
export function segments(p: string): string[] {
  const normalized = normalizePath(p);
  if (normalized === '/' || normalized === '') return [];
  const stripped = strStartsWith(normalized, '/') ? strSlice(normalized, 1) : normalized;
  return strSplit(stripped, '/');
}

/**
 * Normalise an ABSOLUTE POSIX path (dot-segments collapse, trailing slashes
 * strip). Relative inputs THROW (ADR-0199): the VFS layer never guesses an
 * anchor — silently rooting `'foo'` as `'/foo'` used to mask missing cwd
 * resolution in callers (the fs-streams wrong-file bug, review 2026-07-05).
 * cwd anchoring belongs to the layers above (runtime-js fs-path kit, shell
 * `resolve(ctx.cwd, …)`, WASI preopen join).
 *
 * This is the documented invariant for `Vfs` / `FsSync` entry points: every
 * public method normalises (and thereby asserts) its `path` argument before
 * forwarding to the backend.
 */
export function normalizeAbsolute(p: string): string {
  assertString(p);
  if (!strStartsWith(p, '/')) {
    throw new Error(`VFS path must be absolute (ADR-0199); got: '${p}'`);
  }
  return normalizePath(p);
}
