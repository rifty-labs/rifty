/**
 * POSIX-style path utilities for VFS. We don't depend on Node's `path` so this
 * works untouched inside Workers / browsers / Node.
 *
 * String methods are captured at load, `/` splitting uses `indexOf` + `slice`
 * (never `String.prototype.split`, which dispatches `[Symbol.split]`), and
 * working arrays use a frozen null-prototype subclass so guest overrides of
 * `String.prototype.*` or `Array.prototype['0']` cannot smuggle non-string or
 * `/`-containing entry names into VFS directories (ADR-0626).
 */
import { VfsError } from './errors.ts';

const call = Function.prototype.call;
const bind = Function.prototype.bind;
/** A bound `call` (as `vfs-nodes.ts`): no rest array per call. */
const uncurry = <T, A extends unknown[], R>(fn: (this: T, ...args: A) => R) =>
  bind.call(call, fn) as (self: T, ...args: A) => R;
const NativeArray = Array;
const ArrayPrototype = NativeArray.prototype;
const ObjectFreeze = Object.freeze;
const ObjectSetPrototypeOf = Object.setPrototypeOf;
const strStartsWith = uncurry(String.prototype.startsWith);
const strEndsWith = uncurry(String.prototype.endsWith);
const strIncludes = uncurry(String.prototype.includes);
const strIndexOf = uncurry(String.prototype.indexOf);
const strSlice = uncurry(String.prototype.slice);
const strLastIndexOf = uncurry(String.prototype.lastIndexOf);
const NativeError = Error;
const NativeTypeError = TypeError;

class NullArray<T> extends NativeArray<T> {}
ObjectSetPrototypeOf(NullArray.prototype, null);
ObjectFreeze(NullArray.prototype);

/** Split `s` on `'/'` without invoking `String.prototype[Symbol.split]` or `Array.prototype`. */
function splitSlash(s: string): string[] {
  const out = new NullArray<string>();
  let len = 0;
  let start = 0;
  for (;;) {
    const idx = strIndexOf(s, '/', start);
    if (idx === -1) {
      out[len++] = start === 0 ? s : strSlice(s, start);
      return out;
    }
    out[len++] = strSlice(s, start, idx);
    start = idx + 1;
  }
}

/** Like {@link splitSlash}, restoring `Array.prototype` for callers outside `path.ts` (never calls `[Symbol.split]`). */
export function splitSlashArray(s: string): string[] {
  const out = splitSlash(s);
  ObjectSetPrototypeOf(out, ArrayPrototype);
  return out;
}

function joinSlash(arr: readonly string[], len: number): string {
  if (len === 0) return '';
  let out = arr[0] as string;
  for (let i = 1; i < len; i++) out += `/${arr[i] as string}`;
  return out;
}

function assertString(p: string): void {
  if (typeof p !== 'string') throw new NativeTypeError('VFS path must be a string');
}

function assertAbsolute(p: string): void {
  assertString(p);
  if (!strStartsWith(p, '/')) {
    throw new NativeError(`VFS path must be absolute (ADR-0199); got: '${p}'`);
  }
}

/** Check the caller's path before a physical `..` walk can root it. */
export function absoluteWalkPath(p: string): string {
  assertAbsolute(p);
  return walkPath(p);
}

export function assertLinkTarget(target: string, path: string): void {
  assertString(target);
  if (target === '') throw new VfsError('ENOENT', path);
  if (strIncludes(target, '\0') || strIncludes(path, '\0'))
    throw Object.assign(new NativeTypeError('Link target and path must not contain null bytes'), {
      code: 'ERR_INVALID_ARG_VALUE',
    });
}

export function isAbsolute(p: string): boolean {
  assertString(p);
  return strStartsWith(p, '/');
}

/**
 * Whether a `/`-led path holds a `.` or `..` segment: each `/.` checked, nothing split. Indexes
 * stay below `p.length` (past it a string index reads `String.prototype`).
 */
function hasDotSegment(p: string): boolean {
  const end = p.length;
  for (let i = strIndexOf(p, '/.'); i !== -1; i = strIndexOf(p, '/.', i + 1)) {
    if (i + 2 === end || p[i + 2] === '/') return true;
    if (p[i + 2] === '.' && (i + 3 === end || p[i + 3] === '/')) return true;
  }
  return false;
}

export function normalizePath(p: string): string {
  assertString(p);
  if (p === '' || p === '.') return '/';
  // Fast path (#10, perf audit 2026-06-05): an already-normalized ABSOLUTE
  // path is returned untouched — no split/stack alloc. Absolute-only by
  // design; relative inputs fall through to the slow path unchanged.
  if (p === '/') return '/';
  if (strStartsWith(p, '/') && !strEndsWith(p, '/') && !strIncludes(p, '//') && !hasDotSegment(p))
    return p;
  const absolute = strStartsWith(p, '/');
  const parts = splitSlash(p);
  const stack = new NullArray<string>();
  let len = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === undefined || part === '' || part === '.') continue;
    if (part === '..') {
      if (len > 0 && stack[len - 1] !== '..') {
        len--;
      } else if (!absolute) {
        stack[len++] = '..';
      }
      continue;
    }
    stack[len++] = part;
  }
  const joined = joinSlash(stack, len);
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
  const kept = new NullArray<string>();
  let len = 0;
  let dotDot = false;
  const parts = splitSlash(p);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === undefined || part === '' || part === '.') continue;
    if (part === '..') {
      if (len === 0) continue;
      dotDot = true;
    }
    kept[len++] = part;
  }
  return dotDot ? `/${joinSlash(kept, len)}` : normalizePath(p);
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
  const filtered = new NullArray<string>();
  let len = 0;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (typeof s === 'string' && s.length > 0) filtered[len++] = s;
  }
  if (len === 0) return '.';
  const first = filtered[0] ?? '';
  const absolute = strStartsWith(first, '/');
  // `normalizePath` drops the empty parts a `//` makes (no RegExp: a guest may replace its methods).
  const normalized = normalizePath(joinSlash(filtered, len));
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
  if (normalized === '/' || normalized === '') return new NativeArray<string>();
  const stripped = strStartsWith(normalized, '/') ? strSlice(normalized, 1) : normalized;
  const out = splitSlash(stripped);
  ObjectSetPrototypeOf(out, ArrayPrototype);
  return out;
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
  assertAbsolute(p);
  return normalizePath(p);
}
