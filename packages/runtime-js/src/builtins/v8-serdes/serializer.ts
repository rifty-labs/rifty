/** `internalBinding('serdes').Serializer`: V8 13.6 `ValueSerializer` under Node's delegate (`src/node_serdes.cc`). */
import { Buffer, primordials } from '@riftydev/io';
import * as types from '../util-types.ts';
import {
  ERROR_NAMES,
  ERROR_TAG,
  REGEXP_FLAGS,
  TAG,
  VERSION,
  VIEW_BACKED_BY_RAB,
  VIEW_TAGS,
  argumentType,
} from './wire.ts';

const P = primordials as unknown as {
  DatePrototypeGetTime(value: object): number;
  MapPrototypeForEach(map: object, visit: (item: unknown, key: unknown) => void): void;
  SetPrototypeForEach(set: object, visit: (item: unknown) => void): void;
  BooleanPrototypeValueOf(value: object): boolean;
  NumberPrototypeValueOf(value: object): number;
  BigIntPrototypeValueOf(value: object): bigint;
  StringPrototypeCharCodeAt(value: string, index: number): number;
  StringPrototypeValueOf(value: object): string;
  TypedArrayPrototypeGetSymbolToStringTag(value: object): string;
  ObjectPrototypeToString(value: object): string;
  ObjectGetPrototypeOf(value: object): object | null;
  ObjectGetOwnPropertyDescriptor(value: object, key: symbol): PropertyDescriptor | undefined;
  ObjectHasOwn(value: object, key: string): boolean;
  SymbolToStringTag: symbol;
  ObjectPrototypePropertyIsEnumerable(value: object, key: number): boolean;
};

interface ResizableArrayBuffer extends ArrayBuffer {
  readonly resizable?: boolean;
  readonly maxByteLength: number;
  readonly detached?: boolean;
}

/** What Node's `lib/v8.js` puts on the prototype, and a subclass on the instance. */
interface Delegate {
  _getDataCloneError(message: string): unknown;
  _writeHostObject?: unknown;
  _getSharedArrayBufferId?: unknown;
  /** Ours, for a message: a platform object is refused, where `v8.serialize` writes `{}` as Node. */
  _refusesPlatformObjects?: boolean;
}

const isSmi = (value: number): boolean => (value | 0) === value && !Object.is(value, -0);
/** An array index: V8 keeps it as an element and lists it as a number. */
const elementKey = (key: string): string | number => {
  const index = +key;
  return index >>> 0 === index && index < 4294967295 && `${index}` === key ? index : key;
};
/** V8 reads no @@toStringTag getter. Only an untagged Object can take the plain shortcut. */
function receiverTag(value: object): string | undefined {
  for (let link: object | null = value; link !== null; link = P.ObjectGetPrototypeOf(link)) {
    if (link !== value && types.isProxy(link)) return;
    const tag = P.ObjectGetOwnPropertyDescriptor(link, P.SymbolToStringTag);
    if (!tag) continue;
    if (!P.ObjectHasOwn(tag, 'value') || typeof tag.value !== 'string' || tag.value === 'Object')
      return;
    break;
  }
  return P.ObjectPrototypeToString(value);
}

/** Kinds V8 refuses that may hold own enumerable properties; the rest are found by `isRefusedLeaf`. */
const isRefused = (value: object): boolean =>
  typeof value === 'function' ||
  types.isArgumentsObject(value) ||
  types.isPromise(value) ||
  types.isWeakMap(value) ||
  types.isWeakSet(value) ||
  types.isGeneratorObject(value) ||
  types.isMapIterator(value) ||
  types.isSetIterator(value) ||
  types.isSymbolObject(value);
/** The realm's own words for a value V8 refuses, without Blink's prefix; `undefined` = it clones. */
function refusal(value: unknown): string | undefined {
  try {
    // Read here: the isolate host installs it after this module loads. By `globalThis`: a free name
    // makes the bundler rename the guest's own `structuredClone`, and its `name` with it.
    globalThis.structuredClone(value);
    return undefined;
  } catch (error) {
    return (error as Error).message.replace(/^Failed to execute '[^']*' on '[^']*': /u, '');
  }
}

const NOT_LATIN1 = /[^\0-\xff]/;
const charCodeAt = P.StringPrototypeCharCodeAt;

export class Serializer {
  #bytes = new Uint8Array(64);
  #view = new DataView(this.#bytes.buffer);
  #size = 0;
  #viewsAsHostObjects = false;
  readonly #ids = new Map<object, number>();
  readonly #transfers = new Map<ArrayBuffer, number>();

  /** Room for `count` more bytes; answers where they start. */
  #reserve(count: number): number {
    const start = this.#size;
    this.#size += count;
    if (this.#size > this.#bytes.length) {
      const grown = new Uint8Array(Math.max(this.#size, this.#bytes.length * 2));
      grown.set(this.#bytes.subarray(0, start));
      this.#bytes = grown;
      this.#view = new DataView(grown.buffer);
    }
    return start;
  }

  #byte(value: number): void {
    const at = this.#reserve(1);
    this.#bytes[at] = value;
  }

  #varint(value: number): void {
    let rest = value;
    for (; rest > 0x7f; rest >>>= 7) this.#byte((rest & 0x7f) | 0x80);
    this.#byte(rest);
  }

  #raw(source: Uint8Array): void {
    const at = this.#reserve(source.length);
    this.#bytes.set(source, at);
  }

  #double(value: number): void {
    const at = this.#reserve(8);
    this.#view.setFloat64(at, value, true);
  }

  #number(value: number): void {
    if (isSmi(value)) {
      this.#byte(TAG.int32);
      this.#varint(((value << 1) ^ (value >> 31)) >>> 0);
    } else {
      this.#byte(TAG.double);
      this.#double(value);
    }
  }

  #bigint(value: bigint): void {
    const negative = value < 0n;
    let rest = negative ? -value : value;
    const digits: bigint[] = [];
    for (; rest > 0n; rest >>= 64n) digits.push(rest & 0xffffffffffffffffn);
    this.#varint(((digits.length * 8) << 1) | (negative ? 1 : 0));
    for (const digit of digits) {
      const at = this.#reserve(8);
      this.#view.setBigUint64(at, digit, true);
    }
  }

  #string(value: string): void {
    const { length } = value;
    if (!NOT_LATIN1.test(value)) {
      this.#byte(TAG.oneByteString);
      this.#varint(length);
      const at = this.#reserve(length);
      const bytes = this.#bytes;
      for (let i = 0; i < length; i++) bytes[at + i] = charCodeAt(value, i);
      return;
    }
    let varint = 1;
    for (let rest = length * 2; rest > 0x7f; rest >>>= 7) varint++;
    // The characters start at an even offset.
    if ((this.#size + 1 + varint) & 1) this.#byte(TAG.padding);
    this.#byte(TAG.twoByteString);
    this.#varint(length * 2);
    const at = this.#reserve(length * 2);
    const units = new Uint16Array(this.#bytes.buffer, at, length);
    for (let i = 0; i < length; i++) units[i] = charCodeAt(value, i);
  }

  #refuse(message: string): never {
    throw (this as unknown as Delegate)._getDataCloneError(message);
  }

  #object(value: unknown): void {
    if (typeof value === 'number') this.#number(value);
    else if (typeof value === 'string') this.#string(value);
    else if (value === undefined) this.#byte(TAG.undefined);
    else if (value === null) this.#byte(TAG.null);
    else if (typeof value === 'boolean') this.#byte(value ? TAG.true : TAG.false);
    else if (typeof value === 'bigint') {
      this.#byte(TAG.bigint);
      this.#bigint(value);
    } else if (typeof value === 'symbol') this.#refuse(refusal(value) as string);
    else {
      if (types.isArrayBufferView(value) && !this.#viewsAsHostObjects && !this.#ids.has(value))
        this.#receiver(value.buffer);
      this.#receiver(value as object);
    }
  }

  #receiver(value: object): void {
    const known = this.#ids.get(value);
    if (known !== undefined) {
      this.#byte(TAG.objectReference);
      this.#varint(known);
      return;
    }
    this.#ids.set(value, this.#ids.size);
    if (types.isProxy(value)) this.#refuse(refusal(value) as string);
    else if (Array.isArray(value)) this.#array(value);
    else if (types.isArrayBufferView(value)) this.#arrayBufferView(value);
    else this.#tagged(value);
  }

  #tagged(value: object): void {
    // A hint only: try the likely slot before paying for unrelated throwing probes.
    const tag = receiverTag(value);
    if (tag === '[object Object]') this.#plain(value);
    else if (tag === '[object Date]' && types.isDate(value)) this.#date(value);
    else if (tag === '[object Map]' && types.isMap(value))
      this.#collection(value, TAG.beginMap, TAG.endMap);
    else if (tag === '[object Set]' && types.isSet(value))
      this.#collection(value, TAG.beginSet, TAG.endSet);
    else if (tag === '[object RegExp]' && types.isRegExp(value)) this.#regexp(value);
    else if (tag === '[object ArrayBuffer]' && types.isArrayBuffer(value)) this.#arrayBuffer(value);
    else if (isRefused(value)) this.#refuse(refusal(value) as string);
    else if (types.isArrayBuffer(value)) this.#arrayBuffer(value);
    else if (types.isSharedArrayBuffer(value)) this.#sharedArrayBuffer(value);
    else if (types.isMap(value)) this.#collection(value, TAG.beginMap, TAG.endMap);
    else if (types.isSet(value)) this.#collection(value, TAG.beginSet, TAG.endSet);
    else if (types.isDate(value)) this.#date(value);
    else if (types.isRegExp(value)) this.#regexp(value);
    else if (types.isBoxedPrimitive(value)) this.#boxed(value);
    else if (types.isNativeError(value)) this.#error(value);
    else this.#plain(value);
  }

  #date(value: Date): void {
    this.#byte(TAG.date);
    this.#double(P.DatePrototypeGetTime(value));
  }

  #regexp(value: RegExp): void {
    this.#byte(TAG.regexp);
    this.#string(value.source);
    let flags = 0;
    for (const flag of value.flags) flags |= 1 << REGEXP_FLAGS.indexOf(flag);
    this.#varint(flags);
  }

  #plain(value: object): void {
    const keys = Object.keys(value);
    const proto = Object.getPrototypeOf(value);
    if (keys.length === 0 && proto !== Object.prototype && proto !== null) {
      if ((this as unknown as Delegate)._refusesPlatformObjects)
        this.#refuse(`${P.ObjectPrototypeToString(value)} is a platform object.`);
      const message = refusal(value); // no property to read: the probe runs no guest code
      // V8 names a refused kind so; a host class (`URL`) is Blink's refusal, a plain object to Node.
      if (message !== undefined && /^(?:#<|\[object )/u.test(message)) this.#refuse(message);
    }
    this.#byte(TAG.beginObject);
    const written = this.#properties(value, keys);
    this.#byte(TAG.endObject);
    this.#varint(written);
  }

  #properties(value: object, keys: readonly string[]): number {
    let written = 0;
    for (const key of keys) {
      if (!Object.hasOwn(value, key)) continue; // a getter deleted it
      const member = (value as Record<string, unknown>)[key];
      this.#object(elementKey(key));
      this.#object(member);
      written++;
    }
    return written;
  }

  #array(value: readonly unknown[]): void {
    const { length } = value;
    let dense = true;
    let doubles = false;
    let numbers = true;
    for (let i = 0; i < length && dense; i++) {
      dense = P.ObjectPrototypePropertyIsEnumerable(value, i);
      if (!dense || !numbers) continue;
      const element = Object.getOwnPropertyDescriptor(value, i)?.value;
      numbers = typeof element === 'number';
      if (numbers && !isSmi(element)) doubles = true;
    }
    this.#byte(dense ? TAG.beginDenseArray : TAG.beginSparseArray);
    this.#varint(length);
    let keys: readonly string[];
    if (dense) {
      for (let i = 0; i < length; i++) {
        if (numbers && doubles) {
          this.#byte(TAG.double);
          this.#double(value[i] as number);
        } else if (Object.hasOwn(value, i)) this.#object(value[i]);
        else this.#byte(TAG.theHole); // a getter deleted it
      }
      keys = Object.keys(value).filter((key) => typeof elementKey(key) === 'string');
    } else keys = Object.keys(value);
    const written = this.#properties(value, keys);
    this.#byte(dense ? TAG.endDenseArray : TAG.endSparseArray);
    this.#varint(written);
    this.#varint(length);
  }

  #collection(value: object, begin: number, end: number): void {
    // A copy first: a getter may change the collection.
    const entries: unknown[] = [];
    if (begin === TAG.beginMap)
      P.MapPrototypeForEach(value, (item: unknown, key: unknown) => entries.push(key, item));
    else P.SetPrototypeForEach(value, (item: unknown) => entries.push(item));
    this.#byte(begin);
    for (const entry of entries) this.#object(entry);
    this.#byte(end);
    this.#varint(entries.length);
  }

  #boxed(value: object): void {
    if (types.isBooleanObject(value))
      this.#byte(P.BooleanPrototypeValueOf(value) ? TAG.trueObject : TAG.falseObject);
    else if (types.isNumberObject(value)) {
      this.#byte(TAG.numberObject);
      this.#double(P.NumberPrototypeValueOf(value));
    } else if (types.isBigIntObject(value)) {
      this.#byte(TAG.bigintObject);
      this.#bigint(P.BigIntPrototypeValueOf(value));
    } else {
      this.#byte(TAG.stringObject);
      this.#string(P.StringPrototypeValueOf(value));
    }
  }

  #error(value: Error): void {
    // A `DOMException` is an Error to V8, a class of its own to a clone.
    if (
      (this as unknown as Delegate)._refusesPlatformObjects &&
      P.ObjectPrototypeToString(value) === '[object DOMException]'
    )
      this.#refuse('DOMException is a platform object.');
    const message = Object.getOwnPropertyDescriptor(value, 'message');
    const cause = Object.getOwnPropertyDescriptor(value, 'cause');
    this.#byte(TAG.error);
    const name = ERROR_NAMES[`${value.name}`];
    if (name !== undefined) this.#byte(name);
    if (message && 'value' in message) {
      const text = `${message.value}`;
      this.#byte(ERROR_TAG.message);
      this.#string(text);
    }
    const { stack } = value;
    if (typeof stack === 'string') {
      this.#byte(ERROR_TAG.stack);
      this.#string(stack);
    }
    if (cause && 'value' in cause) {
      this.#byte(ERROR_TAG.cause);
      this.#object(cause.value);
    }
    this.#byte(ERROR_TAG.end);
  }

  #sharedArrayBuffer(value: SharedArrayBuffer): void {
    const getId = (this as unknown as Delegate)._getSharedArrayBufferId;
    if (typeof getId !== 'function') throw new Error('#<SharedArrayBuffer> could not be cloned.');
    const id = getId.call(this, value) >>> 0;
    this.#byte(TAG.sharedArrayBuffer);
    this.#varint(id);
  }

  #arrayBuffer(value: ArrayBuffer): void {
    const transfer = this.#transfers.get(value);
    if (transfer !== undefined) {
      this.#byte(TAG.arrayBufferTransfer);
      this.#varint(transfer);
      return;
    }
    const { resizable, maxByteLength } = value as ResizableArrayBuffer;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(value);
    } catch {
      this.#refuse('An ArrayBuffer is detached and could not be cloned.');
    }
    this.#byte(resizable ? TAG.resizableArrayBuffer : TAG.arrayBuffer);
    this.#varint(bytes.length);
    if (resizable) this.#varint(maxByteLength);
    this.#raw(bytes);
  }

  #arrayBufferView(value: ArrayBufferView): void {
    if (this.#viewsAsHostObjects) {
      this.#byte(TAG.hostObject);
      const write = (this as unknown as Delegate)._writeHostObject;
      if (typeof write !== 'function')
        throw new Error(`${Object.prototype.toString.call(value)} could not be cloned.`);
      write.call(this, value);
      return;
    }
    const name = types.isDataView(value)
      ? 'DataView'
      : P.TypedArrayPrototypeGetSymbolToStringTag(value);
    this.#byte(TAG.arrayBufferView);
    this.#byte(VIEW_TAGS[name] as number);
    this.#varint(value.byteOffset);
    this.#varint(value.byteLength);
    this.#varint((value.buffer as ResizableArrayBuffer).resizable ? VIEW_BACKED_BY_RAB : 0);
  }

  writeHeader(): void {
    this.#byte(TAG.version);
    this.#byte(VERSION);
  }

  writeValue(value: unknown): true {
    this.#object(value);
    return true;
  }

  releaseBuffer(): Buffer {
    const bytes = this.#bytes.slice(0, this.#size);
    this.#size = 0;
    return Buffer.from(bytes.buffer);
  }

  transferArrayBuffer(id: number, buffer: ArrayBuffer): void {
    const key = +id >>> 0;
    if (!types.isArrayBuffer(buffer)) throw argumentType('arrayBuffer must be an ArrayBuffer');
    this.#transfers.set(buffer, key);
  }

  writeUint32(value: number): void {
    this.#varint(+value >>> 0);
  }

  writeUint64(high: number, low: number): void {
    let rest = (BigInt(+high >>> 0) << 32n) | BigInt(+low >>> 0);
    for (; rest > 0x7fn; rest >>= 7n) this.#byte(Number(rest & 0x7fn) | 0x80);
    this.#byte(Number(rest));
  }

  writeDouble(value: number): void {
    this.#double(+value);
  }

  writeRawBytes(source: ArrayBufferView): void {
    if (!ArrayBuffer.isView(source))
      throw argumentType('source must be a TypedArray or a DataView');
    this.#raw(new Uint8Array(source.buffer, source.byteOffset, source.byteLength));
  }

  _setTreatArrayBufferViewsAsHostObjects(value: unknown): void {
    this.#viewsAsHostObjects = Boolean(value);
  }
}
