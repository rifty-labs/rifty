/** V8 13.6's structured-clone wire format, version 15 (`src/objects/value-serializer.cc`). */
import { withCode } from '../../internal/primordial-error.ts';

export const VERSION = 15;

const byte = (char: string): number => char.charCodeAt(0);
export const TAG = {
  version: 0xff,
  padding: 0,
  verifyObjectCount: byte('?'),
  theHole: byte('-'),
  undefined: byte('_'),
  null: byte('0'),
  true: byte('T'),
  false: byte('F'),
  int32: byte('I'),
  uint32: byte('U'),
  double: byte('N'),
  bigint: byte('Z'),
  utf8String: byte('S'),
  oneByteString: byte('"'),
  twoByteString: byte('c'),
  objectReference: byte('^'),
  beginObject: byte('o'),
  endObject: byte('{'),
  beginSparseArray: byte('a'),
  endSparseArray: byte('@'),
  beginDenseArray: byte('A'),
  endDenseArray: byte('$'),
  date: byte('D'),
  trueObject: byte('y'),
  falseObject: byte('x'),
  numberObject: byte('n'),
  bigintObject: byte('z'),
  stringObject: byte('s'),
  regexp: byte('R'),
  beginMap: byte(';'),
  endMap: byte(':'),
  beginSet: byte("'"),
  endSet: byte(','),
  arrayBuffer: byte('B'),
  resizableArrayBuffer: byte('~'),
  arrayBufferTransfer: byte('t'),
  arrayBufferView: byte('V'),
  sharedArrayBuffer: byte('u'),
  hostObject: byte('\\'),
  error: byte('r'),
} as const;

/** `ErrorTag`: the prototype by `name`, then the members in this order. */
export const ERROR_NAMES = {
  __proto__: null,
  EvalError: byte('E'),
  RangeError: byte('R'),
  ReferenceError: byte('F'),
  SyntaxError: byte('S'),
  TypeError: byte('T'),
  URIError: byte('U'),
} as unknown as Readonly<Record<string, number>>;
export const ERROR_TAG = { message: byte('m'), stack: byte('s'), cause: byte('c'), end: byte('.') };

/** `ArrayBufferViewTag` by class name. */
export const VIEW_TAGS = {
  __proto__: null,
  Int8Array: byte('b'),
  Uint8Array: byte('B'),
  Uint8ClampedArray: byte('C'),
  Int16Array: byte('w'),
  Uint16Array: byte('W'),
  Int32Array: byte('d'),
  Uint32Array: byte('D'),
  Float16Array: byte('h'),
  Float32Array: byte('f'),
  Float64Array: byte('F'),
  BigInt64Array: byte('q'),
  BigUint64Array: byte('Q'),
  DataView: byte('?'),
} as unknown as Readonly<Record<string, number>>;
/** The view's buffer is resizable. */
export const VIEW_BACKED_BY_RAB = 2;

/** `JSRegExp::Flag` bits by position; bit 6 is V8's experimental `linear`. */
export const REGEXP_FLAGS = 'gimyus dv';

let made: unknown;
/** An error V8 or Node's C++ makes: its stack begins at the public call (`classes.ts`). */
export function ours<E extends Error>(error: E): E {
  made = error;
  return error;
}
export function takeOurs(error: unknown): boolean {
  const own = error === made;
  made = undefined;
  return own;
}

export const argumentType = (message: string): TypeError =>
  ours(withCode(new TypeError(message), 'ERR_INVALID_ARG_TYPE'));
