/**
 * Worker side of the VFS mirror (ADR-0628): answers the store's metadata calls and file reads by
 * looking the path up in the owner's shared index, as the owner's store would (its walk: a miss names the nearest
 * entry above it — a link is `ELINK`, a file `ENOTDIR`). Each call is one look: `STATE` on and
 * `VER` the same before and after, or the answer is dropped (one retry, then the owner); template
 * text is kept per generation, only from a look that held. `undefined` = ask the owner.
 */
import { VfsError, linkAt } from '../errors.ts';
import { type FsSync, assertReadRange } from '../fs-sync.ts';
import type { FsStat } from '../stat-metadata.ts';
import type { VfsDirent } from '../types.ts';
import {
  CAP,
  ENTRY_WORDS,
  E_DATA,
  E_DATA_LEN,
  E_FIRST,
  E_KIND,
  E_NAME,
  E_NAME_LEN,
  E_NEXT,
  E_NUMS,
  E_PARENT,
  E_TARGET,
  E_TARGET_LEN,
  E_TMPL,
  E_TMPL_LEN,
  GEN,
  HEADER_WORDS,
  KIND_DIR,
  KIND_LINK,
  MARK,
  MAX_NUMS,
  MAX_TEXT,
  ROOT,
  ROOT_PATH,
  ROOT_PATH_LEN,
  STATE,
  TABLE,
  VER,
  hashName,
  loadNumber,
  loadText,
  sameText,
} from './layout.ts';

/** Names of `path` from `start` on are neither empty nor `.`/`..` (as `normalizePath` keeps them). */
function normalizedFrom(path: string, start: number): boolean {
  for (let at = start; ; ) {
    let end = path.indexOf('/', at);
    if (end < 0) end = path.length;
    const dot = path.charCodeAt(at) === 46;
    if (
      end === at ||
      (dot && (end === at + 1 || (end === at + 2 && path.charCodeAt(at + 1) === 46)))
    )
      return false;
    if (end === path.length) return true;
    at = end + 1;
  }
}

/** A section read something no consistent index holds: drop it. */
const TORN = Symbol('torn');
/** The owner answers this call. */
const ASK = Symbol('ask');

type Miss = { readonly miss: 'ENOENT' | 'ENOTDIR' } | { readonly link: string };
interface Found {
  readonly kind: number;
  readonly entry: number;
}

export class ShmMirrorClient {
  readonly #buffer: SharedArrayBuffer;
  #view: Int32Array;
  #units = new Uint16Array(256);
  /** Template pieces by offset, for generation `#gen` (immutable within it). */
  #pieces = new Map<number, string[]>();
  #gen = -1;
  /** Pieces read in the current section, kept only if it validates. */
  #fresh: { gen: number; at: number; pieces: string[] } | null = null;

  constructor(buffer: SharedArrayBuffer) {
    this.#buffer = buffer;
    this.#view = new Int32Array(buffer, 0, buffer.byteLength >> 2);
  }

  /** `read` inside one section; `undefined` when the owner answers. */
  #section<T>(read: (view: Int32Array) => T | typeof ASK): T | undefined {
    for (let attempt = 0; attempt < 2; attempt++) {
      // The buffer grew: a fixed-length view over all of it (length-tracking views are slow).
      if (this.#buffer.byteLength >> 2 !== this.#view.length) {
        this.#view = new Int32Array(this.#buffer, 0, this.#buffer.byteLength >> 2);
      }
      const view = this.#view;
      // Not a mirror buffer (shorter than its header): off.
      if (view.length < HEADER_WORDS) return undefined;
      const ver = Atomics.load(view, VER);
      if (Atomics.load(view, STATE) !== 1) return undefined;
      let result: T | typeof ASK | typeof TORN;
      this.#fresh = null;
      try {
        result = read(view);
      } catch {
        result = TORN;
      }
      // A read-modify-write, not a load: a later publish may put a file's bytes, plain writes, over
      // any word read here, and a CPU may finish a read after a closing load; not after this one. A
      // writer's turn it misses comes after every read of this look, one it sees moved `VER`. Adding
      // 0 takes no count from the writer.
      if (Atomics.add(view, VER, 0) !== ver) continue;
      const fresh = this.#fresh as { gen: number; at: number; pieces: string[] } | null;
      if (fresh !== null && result !== TORN) {
        if (fresh.gen !== this.#gen) {
          this.#pieces = new Map();
          this.#gen = fresh.gen;
        }
        this.#pieces.set(fresh.at, fresh.pieces);
      }
      return result === TORN || result === ASK ? undefined : result;
    }
    return undefined;
  }

  #text(view: Int32Array, at: number, length: number): string {
    if (length < 0 || length > MAX_TEXT) throw TORN;
    if (this.#units.length < length + 2) this.#units = new Uint16Array(length * 2 + 2);
    return loadText(view, at, length, this.#units);
  }

  /** Entry for (`parent`, `path[start, end)`), 0 when absent. */
  #child(view: Int32Array, parent: number, path: string, start: number, end: number): number {
    const table = Atomics.load(view, TABLE);
    const cap = Atomics.load(view, CAP);
    if (cap <= 0 || cap * 2 > view.length) throw TORN;
    const mask = cap - 1;
    const hash = hashName(parent, path, start, end);
    for (let n = 0, i = hash & mask; n < cap; n++, i = (i + 1) & mask) {
      const entry = Atomics.load(view, table + 2 * i + 1);
      if (entry === 0) return 0;
      if (
        Atomics.load(view, table + 2 * i) === hash &&
        Atomics.load(view, entry + E_PARENT) === parent &&
        sameText(
          view,
          Atomics.load(view, entry + E_NAME),
          Atomics.load(view, entry + E_NAME_LEN),
          path,
          start,
          end,
        )
      )
        return entry;
    }
    return 0;
  }

  /**
   * The store's walk to `path`: the entry there, a miss (named by the nearest entry above), or
   * `ASK` — outside the root, or not normalized.
   */
  #walk(view: Int32Array, path: string): Found | Miss | typeof ASK {
    const rootAt = Atomics.load(view, ROOT_PATH);
    const rootLength = Atomics.load(view, ROOT_PATH_LEN);
    if (rootLength < 1 || rootLength > path.length) return ASK;
    if (!sameText(view, rootAt, rootLength, path, 0, rootLength)) return ASK;
    let entry = Atomics.load(view, ROOT);
    let kind = KIND_DIR;
    if (rootLength === path.length) return { kind, entry };
    // Root `/` ends in the separator; any other root is followed by one.
    let start = rootLength === 1 ? 1 : rootLength + 1;
    if (rootLength > 1 && path.charCodeAt(rootLength) !== 47) return ASK;
    if (!normalizedFrom(path, start)) return ASK;
    for (;;) {
      if (kind === KIND_LINK) return { link: path.slice(0, start - 1) };
      if (kind !== KIND_DIR) return { miss: 'ENOTDIR' };
      let end = path.indexOf('/', start);
      if (end < 0) end = path.length;
      const child = this.#child(view, entry, path, start, end);
      if (child === 0) return { miss: 'ENOENT' };
      entry = child;
      kind = Atomics.load(view, entry + E_KIND);
      if (end === path.length) return { kind, entry };
      start = end + 1;
    }
  }

  /** The entry's `lstat` (parsed here: a torn template throws inside the section), `ASK` if opaque. */
  #stat(view: Int32Array, entry: number): FsStat | typeof ASK {
    const blob = Atomics.load(view, entry + E_TMPL);
    if (blob === 0) return ASK;
    const gen = Atomics.load(view, GEN);
    let pieces = gen === this.#gen ? this.#pieces.get(blob) : undefined;
    if (pieces === undefined) {
      pieces = this.#text(view, blob, Atomics.load(view, entry + E_TMPL_LEN)).split(MARK);
      this.#fresh = { gen, at: blob, pieces };
    }
    if (pieces.length - 1 > MAX_NUMS) throw TORN;
    let text = pieces[0] as string;
    for (let i = 1; i < pieces.length; i++) {
      text += String(loadNumber(view, entry + E_NUMS + 2 * (i - 1))) + (pieces[i] as string);
    }
    return JSON.parse(text) as FsStat;
  }

  /**
   * `path` is a well-formed, `\0`-free string; `#walk` hands back what is not normalized. A lone
   * surrogate is the owner's: a binary request carries the path as UTF-8 (it arrives as U+FFFD).
   */
  #plain(path: string): boolean {
    if (typeof path !== 'string') return false;
    for (let i = 0; i < path.length; i++) {
      const unit = path.charCodeAt(i);
      if (unit === 0) return false;
      if (unit < 0xd800 || unit > 0xdfff) continue;
      const next = path.charCodeAt(i + 1);
      if (unit > 0xdbff || !(next >= 0xdc00 && next <= 0xdfff)) return false;
      i++;
    }
    return true;
  }

  #lookup<T>(
    path: string,
    answer: (view: Int32Array, found: Found) => T | typeof ASK,
  ): { found: T } | Miss | undefined {
    if (!this.#plain(path)) return undefined;
    return this.#section((view) => {
      const at = this.#walk(view, path);
      if (at === ASK) return ASK;
      if (!('entry' in at)) return at;
      const value = answer(view, at);
      return value === ASK ? ASK : { found: value };
    });
  }

  /** A miss as the store throws it. */
  #throw(path: string, miss: Miss): never {
    if ('link' in miss) throw linkAt(miss.link);
    throw new VfsError(miss.miss, path);
  }

  /** `lstat`-like: the entry's stat (a link's own); `link` = what a final link answers. */
  #statOf(path: string, follow: boolean): { stat: FsStat | null } | Miss | undefined {
    const result = this.#lookup(path, (view, found) => {
      if (follow && found.kind === KIND_LINK) return { stat: null };
      const stat = this.#stat(view, found.entry);
      return stat === ASK ? ASK : { stat };
    });
    return result && 'found' in result ? result.found : result;
  }

  existsSync(path: string): boolean | undefined {
    const result = this.#lookup(path, (_view, found) => found.kind);
    if (result === undefined) return undefined;
    if ('found' in result) {
      if (result.found === KIND_LINK) throw linkAt(path);
      return true;
    }
    if ('link' in result) this.#throw(path, result);
    return false;
  }

  statSync(path: string): FsStat | undefined {
    const result = this.#statOf(path, true);
    if (result === undefined) return undefined;
    if (!('stat' in result)) this.#throw(path, result);
    if (result.stat === null) throw linkAt(path);
    return result.stat;
  }

  /** One section: a resync between an `exists` and a `stat` would split the answer. */
  statSyncOrNull(path: string): FsStat | null | undefined {
    const result = this.#statOf(path, true);
    if (result === undefined) return undefined;
    if (!('stat' in result)) {
      if ('link' in result) this.#throw(path, result);
      return null;
    }
    if (result.stat === null) throw linkAt(path);
    return result.stat;
  }

  lstatSync(path: string): FsStat | undefined {
    const result = this.#statOf(path, false);
    if (result === undefined) return undefined;
    if (!('stat' in result)) this.#throw(path, result);
    return result.stat as FsStat;
  }

  readlinkSync(path: string): string | undefined {
    const result = this.#lookup(path, (view, found) =>
      found.kind === KIND_LINK
        ? this.#text(
            view,
            Atomics.load(view, found.entry + E_TARGET),
            Atomics.load(view, found.entry + E_TARGET_LEN),
          )
        : null,
    );
    if (result === undefined) return undefined;
    if (!('found' in result)) this.#throw(path, result);
    if (result.found === null) throw new VfsError('EINVAL', path);
    return result.found;
  }

  realpathSync(path: string): string | undefined {
    const result = this.#lookup(path, (_view, found) => found.kind);
    if (result === undefined) return undefined;
    if (!('found' in result)) this.#throw(path, result);
    if (result.found === KIND_LINK) throw linkAt(path);
    return path;
  }

  readdirSync(path: string): VfsDirent[] | undefined {
    const result = this.#lookup(path, (view, found) => {
      if (found.kind !== KIND_DIR) return { kind: found.kind, children: [] };
      const children: Array<[string, number]> = [];
      const limit = view.length / ENTRY_WORDS;
      for (let at = Atomics.load(view, found.entry + E_FIRST); at !== 0; ) {
        if (children.length > limit) throw TORN;
        const name = this.#text(
          view,
          Atomics.load(view, at + E_NAME),
          Atomics.load(view, at + E_NAME_LEN),
        );
        children.push([name, Atomics.load(view, at + E_KIND)]);
        at = Atomics.load(view, at + E_NEXT);
      }
      return { kind: found.kind, children };
    });
    if (result === undefined) return undefined;
    if (!('found' in result)) this.#throw(path, result);
    const { kind, children } = result.found;
    if (kind === KIND_LINK) throw linkAt(path);
    if (kind !== KIND_DIR) throw new VfsError('ENOTDIR', path);
    // Every store lists by UTF-16 code unit order.
    children.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return children.map(([name, child]) => ({
      name,
      isFile: child !== KIND_DIR && child !== KIND_LINK,
      isDirectory: child === KIND_DIR,
      isSymbolicLink: child === KIND_LINK,
    }));
  }

  /** Bytes `[position, position + length)` of the file at `entry`, clamped to its end; a copy. */
  #bytes(view: Int32Array, entry: number, position: number, length: number): Uint8Array {
    const at = Atomics.load(view, entry + E_DATA) * 4;
    const size = Atomics.load(view, entry + E_DATA_LEN);
    if (at < HEADER_WORDS * 4 || size < 0 || at + size > view.byteLength) throw TORN;
    const start = Math.min(position, size);
    const count = Math.min(length, size - start);
    const out = new Uint8Array(count);
    out.set(new Uint8Array(this.#buffer, at + start, count));
    return out;
  }

  #read(path: string, position: number, length: number): Uint8Array | undefined {
    const result = this.#lookup(path, (view, found) => ({
      kind: found.kind,
      bytes:
        found.kind === KIND_DIR || found.kind === KIND_LINK
          ? null
          : this.#bytes(view, found.entry, position, length),
    }));
    if (result === undefined) return undefined;
    if (!('found' in result)) this.#throw(path, result);
    const { kind, bytes } = result.found;
    if (kind === KIND_LINK) throw linkAt(path);
    if (bytes === null) throw new VfsError('EISDIR', path);
    return bytes;
  }

  readFileBytesSync(path: string): Uint8Array | undefined {
    return this.#read(path, 0, Number.MAX_SAFE_INTEGER);
  }

  readFileRangeSync(path: string, position: number, length: number): Uint8Array | undefined {
    assertReadRange(position, length);
    return this.#read(path, position, length);
  }
}

/** The store calls by path alone the mirror answers; `readFileRangeSync` is the other one. */
export const MIRRORED_CALLS = [
  'existsSync',
  'statSync',
  'statSyncOrNull',
  'lstatSync',
  'readdirSync',
  'readlinkSync',
  'realpathSync',
  'readFileBytesSync',
] as const;

/**
 * `inner` (the RPC view of the owner's store) with its metadata calls and file reads answered from the
 * owner's mirror in `buffer` when it can (ADR-0628). Every other method and accessor of `inner`
 * runs on `inner` itself (its `#private` state stays its own); its own enumerable properties stay
 * enumerable. The client lives only here.
 */
export function mirrorReads<T extends FsSync>(inner: T, buffer: SharedArrayBuffer): T {
  const client = new ShmMirrorClient(buffer);
  const owner = inner as unknown as Record<PropertyKey, unknown>;
  const view = Object.create(inner) as Record<PropertyKey, unknown>;
  const listed = (key: PropertyKey) => Object.getOwnPropertyDescriptor(inner, key)?.enumerable;
  for (const call of MIRRORED_CALLS) {
    const answer = (path: string) => {
      const local = client[call](path);
      return local === undefined ? inner[call](path) : local;
    };
    Object.defineProperty(view, call, { value: answer, enumerable: listed(call) === true });
  }
  Object.defineProperty(view, 'readFileRangeSync', {
    value: (path: string, position: number, length: number) =>
      client.readFileRangeSync(path, position, length) ??
      inner.readFileRangeSync(path, position, length),
    enumerable: listed('readFileRangeSync') === true,
  });
  for (let at: object | null = inner; at !== null && at !== Object.prototype; ) {
    for (const key of Reflect.ownKeys(at)) {
      if (key === 'constructor' || Object.hasOwn(view, key)) continue;
      const member = Object.getOwnPropertyDescriptor(at, key) as PropertyDescriptor;
      const enumerable = at === inner && member.enumerable === true;
      if (typeof member.value === 'function') {
        const call = (...args: unknown[]) =>
          (owner[key] as (...args: unknown[]) => unknown).apply(inner, args);
        Object.defineProperty(view, key, { value: call, enumerable });
      } else if (member.get !== undefined || member.set !== undefined || at === inner) {
        Object.defineProperty(view, key, {
          get: () => owner[key],
          set: (value: unknown) => {
            owner[key] = value;
          },
          enumerable,
        });
      }
    }
    at = Object.getPrototypeOf(at) as object | null;
  }
  return view as T;
}
