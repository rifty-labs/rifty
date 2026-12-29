import { type CanonicalEncoding, encode, utf8EncodeInto } from './buffer-codec.ts';
import { bufferOutOfBounds } from './buffer-limits.ts';
import { byteLengthOf, bytesOf } from './util/view-bytes.ts';

const stringSlice = String.prototype.slice;
const typedArraySet = Uint8Array.prototype.set;
const min = Math.min;
const mathTrunc = Math.trunc;
const reflectApply = Reflect.apply;
const TypeErrorCtor = TypeError;

/** Bound the input before encoding. Base64 can skip arbitrarily many non-alphabet characters. */
export function writeEncoded(
  into: Uint8Array,
  s: string,
  encoding: CanonicalEncoding,
  offset: number,
  room: number,
): number {
  if (typeof s !== 'string') {
    throw Object.assign(new TypeErrorCtor('argument must be a string'), {
      code: 'ERR_INVALID_ARG_TYPE',
    });
  }
  if (room === 0) return 0;
  let units = room;
  // One extra code unit preserves a pair across the UTF-8 prefix boundary.
  if (encoding === 'utf8') units++;
  else if (encoding === 'utf16le') units = mathTrunc(room / 2);
  else if (encoding === 'hex') units *= 2;
  else if (encoding === 'base64' || encoding === 'base64url') units = s.length;
  const prefix = s.length > units ? reflectApply(stringSlice, s, [0, units]) : s;

  if (encoding === 'utf8') {
    // Coercing the encoding can shrink the store. Check the view before addressing its bytes.
    const size = byteLengthOf(into);
    if (offset > size) throw bufferOutOfBounds('offset');
    if (room > size - offset) throw bufferOutOfBounds('length');
    const dest = bytesOf(into, offset, room);
    try {
      return utf8EncodeInto(prefix, dest).written;
    } catch (e) {
      // Chromium rejects shared and resizable destinations. Copy the bounded prefix below.
      if (!(e instanceof TypeErrorCtor)) throw e;
    }
  }
  const bytes = encode(prefix, encoding);
  let n = min(bytes.length, room);
  if (encoding === 'utf8') while (n > 0 && ((bytes[n] ?? 0) & 0xc0) === 0x80) n--;
  reflectApply(typedArraySet, into, [n === bytes.length ? bytes : bytesOf(bytes, 0, n), offset]);
  return n;
}
