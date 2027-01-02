/**
 * The guest's one UTF-8 codec (ADR-0557 §5, ADR-0577): what Node's C++ `encoding_binding` does for
 * `lib/internal/encoding.js` (`node-encoding.ts`) and what the shim writes to the host; and the one-byte and UTF-16
 * encodes of Node's native stream writes (`stdio-streams.ts`). Whole inputs only: Node's class keeps the stream
 * state itself. Differential-tested against Node (`tests/text-codec.test.ts`). Reads no intrinsic past load
 * (`tools/checks/primordials-only.mjs`), nor one a captured function reads inside (a species: no `slice`).
 */

// Captured at load, before guest code: a guest replacing a global or a prototype member must not
// break the runtime's own encode/decode, nor mute the host's fatal diagnostic (ADR-0557 §5).
const Uint8ArrayPrimordial = Uint8Array;
const Uint16ArrayPrimordial = Uint16Array;
const TypeErrorPrimordial = TypeError;
const reflectApplyPrimordial = Reflect.apply;
const fromCharCodePrimordial = String.fromCharCode;
const objectAssignPrimordial = Object.assign;
const functionCallPrimordial = Function.prototype.call;
const TypedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as Uint8Array;
const charCodeAt = functionCallPrimordial.bind(String.prototype.charCodeAt) as (
  s: string,
  at: number,
) => number;
const lengthOf = functionCallPrimordial.bind(
  Object.getOwnPropertyDescriptor(TypedArrayPrototype, 'length')?.get as (
    this: Uint8Array,
  ) => number,
) as (bytes: Uint8Array) => number;
const bufferOf = functionCallPrimordial.bind(
  Object.getOwnPropertyDescriptor(TypedArrayPrototype, 'buffer')?.get as (
    this: Uint8Array,
  ) => ArrayBufferLike,
) as (bytes: Uint8Array) => ArrayBufferLike;
const byteOffsetOf = functionCallPrimordial.bind(
  Object.getOwnPropertyDescriptor(TypedArrayPrototype, 'byteOffset')?.get as (
    this: Uint8Array,
  ) => number,
) as (bytes: Uint8Array) => number;
const typedArraySet = functionCallPrimordial.bind(TypedArrayPrototype.set) as (
  dest: Uint8Array,
  src: Uint8Array,
  offset?: number,
) => void;

const REPLACEMENT = 0xfffd;

/** UTF-8 of a string with no member lookup the guest can replace (the host's own writes). */
export function encodeUtf8(s: string): Uint8Array {
  const len = s.length;
  if (len === 0) return new Uint8ArrayPrimordial(0);
  let i = 0;
  let prefix: Uint8Array | null = null;
  // Optimistic single-pass ASCII path: 1 allocation and 0 copies when pure ASCII.
  if (charCodeAt(s, 0) < 0x80) {
    const out = new Uint8ArrayPrimordial(len);
    const limit4 = len - 3;
    while (i < limit4) {
      const c0 = charCodeAt(s, i);
      const c1 = charCodeAt(s, i + 1);
      const c2 = charCodeAt(s, i + 2);
      const c3 = charCodeAt(s, i + 3);
      if ((c0 | c1 | c2 | c3) >= 0x80) break;
      out[i] = c0;
      out[i + 1] = c1;
      out[i + 2] = c2;
      out[i + 3] = c3;
      i += 4;
    }
    while (i < len) {
      const c = charCodeAt(s, i);
      if (c >= 0x80) {
        prefix = out;
        break;
      }
      out[i++] = c;
    }
    if (prefix === null) return out;
  }
  const maxBytes = i + (len - i) * 3;
  const room = new Uint8ArrayPrimordial(maxBytes);
  if (prefix !== null && i > 0) {
    typedArraySet(room, new Uint8ArrayPrimordial(bufferOf(prefix), 0, i));
  }
  const { written } = encodeUtf8Range(s, len, i, room, i, maxBytes);
  if (written === maxBytes) return room;
  const out = new Uint8ArrayPrimordial(written);
  typedArraySet(out, new Uint8ArrayPrimordial(bufferOf(room), 0, written));
  return out;
}

/** Node's `latin1`/`ascii` write: each code unit's low byte. */
export function encodeLatin1(s: string): Uint8Array {
  const out = new Uint8ArrayPrimordial(s.length);
  for (let i = 0; i < s.length; i++) out[i] = charCodeAt(s, i);
  return out;
}

/** Node's `utf16le`/`ucs2` write: each code unit, little-endian, lone surrogates kept. */
export function encodeUtf16le(s: string): Uint8Array {
  const out = new Uint8ArrayPrimordial(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    const unit = charCodeAt(s, i);
    out[i * 2] = unit;
    out[i * 2 + 1] = unit >> 8;
  }
  return out;
}

function encodeUtf8Range(
  s: string,
  len: number,
  readStart: number,
  dest: Uint8Array,
  writtenStart: number,
  room: number,
): { read: number; written: number } {
  let read = readStart;
  let written = writtenStart;
  const remainingIn = len - read;
  const remainingOut = room - written;
  const asciiCount = remainingIn < remainingOut ? remainingIn : remainingOut;
  const asciiEnd4 = read + asciiCount - 3;
  while (read < asciiEnd4) {
    const c0 = charCodeAt(s, read);
    const c1 = charCodeAt(s, read + 1);
    const c2 = charCodeAt(s, read + 2);
    const c3 = charCodeAt(s, read + 3);
    if ((c0 | c1 | c2 | c3) >= 0x80) break;
    dest[written] = c0;
    dest[written + 1] = c1;
    dest[written + 2] = c2;
    dest[written + 3] = c3;
    read += 4;
    written += 4;
  }
  while (read < len) {
    let cp = charCodeAt(s, read);
    if (cp < 0x80) {
      if (written >= room) break;
      dest[written++] = cp;
      read++;
      continue;
    }
    let units = 1;
    if (cp >= 0xd800 && cp <= 0xdbff && read + 1 < len) {
      const low = charCodeAt(s, read + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
        units = 2;
      }
    }
    if (cp >= 0xd800 && cp <= 0xdfff) cp = REPLACEMENT;
    const size = cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (written + size > room) break;
    if (size === 2) {
      dest[written] = 0xc0 | (cp >> 6);
      dest[written + 1] = 0x80 | (cp & 0x3f);
    } else if (size === 3) {
      dest[written] = 0xe0 | (cp >> 12);
      dest[written + 1] = 0x80 | ((cp >> 6) & 0x3f);
      dest[written + 2] = 0x80 | (cp & 0x3f);
    } else {
      dest[written] = 0xf0 | (cp >> 18);
      dest[written + 1] = 0x80 | ((cp >> 12) & 0x3f);
      dest[written + 2] = 0x80 | ((cp >> 6) & 0x3f);
      dest[written + 3] = 0x80 | (cp & 0x3f);
    }
    written += size;
    read += units;
  }
  return { read, written };
}

/** WHATWG `encodeInto`: whole code points that fit; a lone surrogate is U+FFFD. */
export function encodeIntoUtf8(s: string, dest: Uint8Array): { read: number; written: number } {
  return encodeUtf8Range(s, s.length, 0, dest, 0, lengthOf(dest));
}

/** Code units flushed to a string per `fromCharCode` call (+1: a pair never splits). */
const FLUSH = 0x8000;
const units = new Uint16ArrayPrimordial(FLUSH + 1);
const unitsBuffer = units.buffer;

/** The first `w` buffered units as a string. */
function flush(w: number): string {
  if (w === 0) return '';
  // A view by the captured constructor (`subarray` would read the guest-replaceable species).
  const part = new Uint16ArrayPrimordial(unitsBuffer, 0, w) as unknown as number[];
  return reflectApplyPrimordial(fromCharCodePrimordial, null, part) as string;
}

/** Node's C++ shape: a plain `TypeError` with an own `code`. */
function invalid(): TypeError {
  return objectAssignPrimordial(
    new TypeErrorPrimordial('The encoded data was not valid for encoding utf-8'),
    { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' },
  );
}

/**
 * WHATWG UTF-8 decode of a whole input: maximal subpart → U+FFFD (`fatal`: throws), one leading
 * BOM dropped unless `ignoreBOM`. No closure, no array: pure-ASCII spans decode directly from the
 * input view, non-ASCII units go through one reused buffer.
 */
export function decodeUtf8(bytes: Uint8Array, fatal: boolean, ignoreBOM: boolean): string {
  const n = lengthOf(bytes);
  let i = 0;
  if (!ignoreBOM && n >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3;
  if (i >= n) return '';
  let out = '';
  const buf = bufferOf(bytes);
  const off = byteOffsetOf(bytes);
  let w = 0;
  for (;;) {
    // Fast path whenever scratch is empty (at start and after each flush): scan pure-ASCII spans
    // 4 bytes at a time and decode directly from a primordial Uint8Array view without copying.
    while (i < n) {
      const start = i;
      const limit = i + FLUSH < n ? i + FLUSH : n;
      const limit4 = limit - 3;
      while (
        i < limit4 &&
        (((bytes[i] as number) |
          (bytes[i + 1] as number) |
          (bytes[i + 2] as number) |
          (bytes[i + 3] as number)) &
          0x80) ===
          0
      ) {
        i += 4;
      }
      while (i < limit && (bytes[i] as number) < 0x80) i++;
      if (i > start) {
        const part = new Uint8ArrayPrimordial(buf, off + start, i - start) as unknown as number[];
        out += reflectApplyPrimordial(fromCharCodePrimordial, null, part) as string;
        if (i >= n) return out;
        if (i === limit) continue;
      }
      break;
    }
    while (i < n) {
      if (w >= FLUSH) {
        out += flush(w);
        w = 0;
        break;
      }
      const b0 = bytes[i] as number;
      if (b0 < 0x80) {
        units[w++] = b0;
        i++;
        continue;
      }
      let need: number;
      let lower = 0x80;
      let upper = 0xbf;
      if (b0 >= 0xc2 && b0 <= 0xdf) need = 1;
      else if (b0 >= 0xe0 && b0 <= 0xef) {
        need = 2;
        if (b0 === 0xe0) lower = 0xa0;
        else if (b0 === 0xed) upper = 0x9f;
      } else if (b0 >= 0xf0 && b0 <= 0xf4) {
        need = 3;
        if (b0 === 0xf0) lower = 0x90;
        else if (b0 === 0xf4) upper = 0x8f;
      } else {
        if (fatal) throw invalid();
        units[w++] = REPLACEMENT;
        i++;
        continue;
      }
      let cp = b0 & (need === 1 ? 0x1f : need === 2 ? 0x0f : 0x07);
      let k = 1;
      for (; k <= need && i + k < n; k++) {
        const b = bytes[i + k] as number;
        if (b < lower || b > upper) break;
        cp = (cp << 6) | (b & 0x3f);
        lower = 0x80;
        upper = 0xbf;
      }
      if (k <= need) {
        if (fatal) throw invalid();
        units[w++] = REPLACEMENT;
        i += k;
      } else if (cp >= 0x10000) {
        cp -= 0x10000;
        units[w++] = 0xd800 + (cp >> 10);
        units[w++] = 0xdc00 + (cp & 0x3ff);
        i += k;
      } else {
        units[w++] = cp;
        i += k;
      }
    }
    if (i >= n) return out + flush(w);
  }
}
