/**
 * Shared index of the VFS mirror (ADR-0628): one owner writes, every Worker reads in place.
 * Every access to the buffer but a file's bytes, on both sides, is an `Atomics` op on an `Int32Array`
 * (seq-cst: the version check is sound on weakly ordered CPUs too); bytes are copied plain, the
 * reader's copy closed by a read-modify-write of `VER` (`client.ts` `#bytes`). Offsets and sizes are in Int32 words.
 *
 * Header: `VER` counts the writer's turns on and off; `STATE` 1 = answer locally (the index is
 * built only while it is 0, never changed while it is 1); `ROOT` = the mirrored root's entry, its
 * path a text at `ROOT_PATH`/`ROOT_PATH_LEN` (code units); `TABLE`/`CAP` = hash table of `CAP` slots `[hash, entry]` (entry 0 = empty), keyed by
 * (parent entry, name as UTF-16 code units), linear probing.
 *
 * Entry: kind, parent, first child / next sibling (a directory's children, unordered),
 * name and link target (UTF-16 code units, two per word: no encoder on either side), `lstat` as a JSON template (numbers cut out, the RPC's own encoding)
 * plus its numbers as float64 word pairs, a file's bytes (from a word on, their length in bytes).
 */

export const VER = 0;
export const STATE = 1;
export const ROOT = 2;
export const ROOT_PATH = 3;
export const ROOT_PATH_LEN = 4;
export const TABLE = 5;
export const CAP = 6;
/** Restarts so far: a text at an offset never changes within one. */
export const GEN = 7;
export const HEADER_WORDS = 8;

export const E_KIND = 0;
export const E_PARENT = 1;
export const E_FIRST = 2;
export const E_NEXT = 3;
export const E_NAME = 4;
export const E_NAME_LEN = 5;
export const E_TARGET = 6;
export const E_TARGET_LEN = 7;
export const E_TMPL = 8;
export const E_TMPL_LEN = 9;
export const E_NUMS = 10;
/** Numbers one `lstat` carries at most (size, mode, nlink, three times, ino, birthtime: 8). */
export const MAX_NUMS = 10;
/** A regular file's bytes. */
export const E_DATA = E_NUMS + 2 * MAX_NUMS;
export const E_DATA_LEN = E_DATA + 1;
export const ENTRY_WORDS = E_DATA_LEN + 1;

export const KIND_FILE = 1;
export const KIND_DIR = 2;
export const KIND_LINK = 3;

/** What `JSON.stringify` writes for the placeholder string a template carries per number. */
export const MARK = '"\\u0000"';

/** Longest text a lookup copies (code units); longer → torn. */
export const MAX_TEXT = 1 << 16;

const INITIAL_BYTES = 1 << 20;
/** Reserved address space; pages are committed by `grow` only. */
const MAX_BYTES = 1 << 26;

/** ES2024 growable shared memory (the repo's `lib` predates its types). */
export interface GrowableSharedArrayBuffer extends SharedArrayBuffer {
  readonly growable: boolean;
  readonly maxByteLength: number;
  grow(byteLength: number): void;
}

type Growable = new (
  byteLength: number,
  options: { maxByteLength: number },
) => GrowableSharedArrayBuffer;

/** Looked up per call: a realm without shared memory (no-COI) loads this module too. */
function growableBuffer(bytes: number, max: number): GrowableSharedArrayBuffer {
  const Ctor = (globalThis as { SharedArrayBuffer?: unknown }).SharedArrayBuffer as Growable;
  const buffer = typeof Ctor === 'function' ? new Ctor(bytes, { maxByteLength: max }) : undefined;
  if (buffer?.growable !== true || typeof buffer.grow !== 'function')
    throw new TypeError(
      'no growable SharedArrayBuffer on this host: check mirrorSupported() first',
    );
  return buffer;
}

/**
 * A mirror's buffer, made before any store exists (owner start): all zero, it reads as off, so
 * every reader call asks the owner until a publisher covers a root in it. A reservation past 64 MiB
 * throws (ADR-0628 §Limit); smaller ones exist for tests.
 */
export function mirrorBuffer(
  initialBytes = INITIAL_BYTES,
  maxBytes = MAX_BYTES,
): GrowableSharedArrayBuffer {
  if (!(maxBytes <= MAX_BYTES)) throw new RangeError(`mirror reservation over ${MAX_BYTES} bytes`);
  // The header at least: a section writes it before anything grows the buffer.
  return growableBuffer(Math.max(initialBytes, HEADER_WORDS * 4), maxBytes);
}

/**
 * The host has growable shared memory (feature detection, no throw): no `SharedArrayBuffer`, or a
 * fixed-length one (a constructor that ignores `maxByteLength`) → false, no mirror.
 */
export function mirrorSupported(): boolean {
  try {
    growableBuffer(4, 8);
    return true;
  } catch {
    return false;
  }
}

/** FNV-1a over the parent entry and the UTF-16 code units `text[start, end)`. */
export function hashName(parent: number, text: string, start: number, end: number): number {
  let h = Math.imul(0x811c9dc5 ^ parent, 0x01000193);
  for (let i = start; i < end; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h | 0;
}

/** Words a text of `length` code units takes (two per word). */
export const textWords = (length: number) => (length + 1) >> 1;

/** `text` as UTF-16 code units at `at`, two per word (low half first). */
export function storeText(view: Int32Array, at: number, text: string): void {
  for (let i = 0, w = at; i < text.length; i += 2, w++) {
    const high = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
    Atomics.store(view, w, text.charCodeAt(i) | (high << 16));
  }
}

/** The text at `at` (`length` code units) equals `text[start, end)`. */
export function sameText(
  view: Int32Array,
  at: number,
  length: number,
  text: string,
  start: number,
  end: number,
): boolean {
  if (length !== end - start) return false;
  for (let i = 0; i < length; i += 2) {
    const word = Atomics.load(view, at + (i >> 1));
    if ((word & 0xffff) !== text.charCodeAt(start + i)) return false;
    if (i + 1 < length && word >>> 16 !== text.charCodeAt(start + i + 1)) return false;
  }
  return true;
}

/** The text at `at` (`length` code units), lone surrogates kept; `units` is scratch. */
export function loadText(view: Int32Array, at: number, length: number, units: Uint16Array): string {
  for (let i = 0; i < length; i += 2) {
    const word = Atomics.load(view, at + (i >> 1));
    units[i] = word & 0xffff;
    units[i + 1] = word >>> 16;
  }
  let out = '';
  for (let i = 0; i < length; i += 8192) {
    out += String.fromCharCode.apply(
      null,
      units.subarray(i, Math.min(length, i + 8192)) as unknown as number[],
    );
  }
  return out;
}

const f64 = new Float64Array(1);
const f64Words = new Int32Array(f64.buffer);

export function storeNumber(view: Int32Array, at: number, value: number): void {
  f64[0] = value;
  Atomics.store(view, at, f64Words[0] as number);
  Atomics.store(view, at + 1, f64Words[1] as number);
}

export function loadNumber(view: Int32Array, at: number): number {
  f64Words[0] = Atomics.load(view, at);
  f64Words[1] = Atomics.load(view, at + 1);
  return f64[0] as number;
}
