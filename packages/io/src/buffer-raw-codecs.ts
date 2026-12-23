/**
 * `buf.latin1Slice(start, end)`, `buf.utf8Write(string, offset, length)` and their siblings: the
 * codec members Node's bindings put on `Buffer.prototype`. Undocumented, but busboy (multer, Nest
 * and Express uploads) decodes with them. They take any ArrayBufferView as `this`; ranges are bytes.
 */

import { type CanonicalEncoding, decode } from './buffer-codec.ts';
import { bufferOutOfBounds } from './buffer-limits.ts';
import { writeEncoded } from './buffer-prototype.ts';
import { bytesOf, isView } from './util/view-bytes.ts';

const CODECS: readonly (readonly [member: string, encoding: CanonicalEncoding])[] = [
  ['ascii', 'ascii'],
  ['base64', 'base64'],
  ['base64url', 'base64url'],
  ['latin1', 'latin1'],
  ['hex', 'hex'],
  ['ucs2', 'utf16le'],
  ['utf8', 'utf8'],
];

function coded<E extends Error>(error: E, code: string): E {
  return Object.assign(error, { code });
}

function viewBytes(value: unknown): Uint8Array {
  if (!isView(value))
    throw coded(new TypeError('argument must be a buffer'), 'ERR_INVALID_ARG_TYPE');
  return bytesOf(value);
}

/** Node's `ParseArrayIndex`: `undefined` is the default, a fraction truncates, NaN is 0. */
function arrayIndex(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  const index = Math.trunc(+(value as number)) || 0;
  if (index < 0) throw outOfRange();
  return index;
}
const outOfRange = (): RangeError =>
  coded(new RangeError('Index out of range'), 'ERR_OUT_OF_RANGE');

function sliceOf(view: unknown, encoding: CanonicalEncoding, start: unknown, end: unknown): string {
  const bytes = viewBytes(view);
  if (bytes.length === 0) return '';
  const from = arrayIndex(start, 0);
  const to = Math.max(from, arrayIndex(end, bytes.length));
  if (to > bytes.length) throw outOfRange();
  return decode(bytes.subarray(from, to), encoding);
}

/** Node checks these three in JS, so a bad range is another error and a long length is refused. */
const CHECKED_IN_JS: ReadonlySet<CanonicalEncoding> = new Set(['ascii', 'latin1', 'utf8']);

function writeTo(
  view: unknown,
  encoding: CanonicalEncoding,
  string: unknown,
  offset: unknown,
  length: unknown,
): number {
  if (CHECKED_IN_JS.has(encoding)) {
    const size = (view as ArrayBufferView).byteLength;
    const from = (offset === undefined ? 0 : offset) as number;
    if (from < 0 || from > size) throw bufferOutOfBounds('offset');
    const room = size - from;
    const count = (length === undefined ? room : length) as number;
    if (count < 0 || count > room) throw bufferOutOfBounds('length');
    return writeAt(view, encoding, string, from, count);
  }
  return writeAt(view, encoding, string, offset, length);
}

function writeAt(
  view: unknown,
  encoding: CanonicalEncoding,
  string: unknown,
  offset: unknown,
  length: unknown,
): number {
  const bytes = viewBytes(view);
  if (typeof string !== 'string') {
    throw coded(new TypeError('argument must be a string'), 'ERR_INVALID_ARG_TYPE');
  }
  const from = arrayIndex(offset, 0);
  if (from > bytes.length) throw bufferOutOfBounds('offset');
  const room = bytes.length - from;
  return writeEncoded(bytes, string, encoding, from, Math.min(room, arrayIndex(length, room)));
}

export function installRawCodecs(BufferClass: { readonly prototype: object }): void {
  const proto = BufferClass.prototype as Record<string, unknown>;
  for (const [member, encoding] of CODECS) {
    // Built by a call, so the functions stay anonymous, as Node's.
    proto[`${member}Slice`] = slicer(encoding);
    proto[`${member}Write`] = writer(encoding);
  }
}
const slicer = (encoding: CanonicalEncoding) =>
  function (this: unknown, start: unknown, end: unknown): string {
    return sliceOf(this, encoding, start, end);
  };
const writer = (encoding: CanonicalEncoding) =>
  function (this: unknown, string: unknown, offset: unknown, length: unknown): number {
    return writeTo(this, encoding, string, offset, length);
  };
