/** `internalBinding('serdes').Deserializer`: V8 13.6 `ValueDeserializer` under Node's delegate (`src/node_serdes.cc`). */
import { Buffer } from '@riftydev/io';
import { types } from '../util-types.ts';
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

/** V8's `Nothing`: the data is invalid; `readValue` turns it into its one error. */
const INVALID = Symbol('invalid serialized data');
const invalid = (): never => {
  throw INVALID;
};
/** V8's `kMinimumNonLegacyVersion`: Node reads no older header. */
const OLDEST = 13;
const DATA_ERROR = 'Unable to deserialize cloned data.';

/** `_readHostObject`'s answer for a value that is not there yet: a member of an object or an array only. */
export abstract class LateMember {
  abstract put(target: object, key: PropertyKey): void;
  abstract refuse(): never;
}
const here = (value: unknown): unknown => (value instanceof LateMember ? value.refuse() : value);

/** What Node's `lib/v8.js` puts on the prototype, and a subclass on the instance. */
interface Delegate {
  _readHostObject?: unknown;
}
type ViewConstructor = {
  new (buffer: ArrayBufferLike, byteOffset: number, length: number): ArrayBufferView;
  readonly BYTES_PER_ELEMENT?: number;
};
const viewConstructor = (tag: number): ViewConstructor | undefined => {
  for (const name in VIEW_TAGS)
    if (VIEW_TAGS[name] === tag)
      return (globalThis as never as Record<string, ViewConstructor>)[name];
  return undefined;
};

export class Deserializer {
  readonly buffer: ArrayBufferView;
  readonly #data: Buffer;
  #at = 0;
  #version = 0;
  /** crbug.com/1284506: version 13 data written with version 14's view flags. */
  #brokenVersion13 = false;
  #nextId = 0;
  readonly #objects: object[] = [];
  readonly #transfers = new Map<number, ArrayBufferLike>();

  constructor(buffer: ArrayBufferView) {
    if (!ArrayBuffer.isView(buffer))
      throw argumentType('buffer must be a TypedArray or a DataView');
    this.buffer = buffer;
    this.#data = Buffer.from(buffer.buffer as ArrayBuffer, buffer.byteOffset, buffer.byteLength);
  }

  /** The next byte that is no padding; past the end `invalid`, or -1 for a peek. */
  #tag(peek = false): number {
    let at = this.#at;
    while (this.#data[at] === TAG.padding) at++;
    const tag = this.#data[at];
    if (tag === undefined) return peek ? -1 : invalid();
    if (!peek) this.#at = at + 1;
    return tag;
  }

  /** Consumes `end` if it is next. */
  #ends(end: number): boolean {
    if (this.#tag(true) !== end) return false;
    this.#tag();
    return true;
  }

  #varint(): number {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = this.#data[this.#at];
      if (byte === undefined) return invalid();
      if (shift >= 32) return value >>> 0;
      this.#at++;
      value |= (byte & 0x7f) << shift;
      if (byte < 0x80) return value >>> 0;
    }
  }

  #raw(length: number): Buffer {
    const end = this.#at + length;
    if (!(length >= 0 && end <= this.#data.length)) return invalid();
    const bytes = this.#data.subarray(this.#at, end);
    this.#at = end;
    return bytes as Buffer;
  }

  #double(): number {
    return this.#raw(8).readDoubleLE(0);
  }

  #bigint(): bigint {
    const bitfield = this.#varint();
    if (bitfield === 1) return invalid(); // V8 has no negative zero
    const bytes = this.#raw(bitfield >>> 1);
    let value = 0n;
    for (let i = bytes.length - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[i] as number);
    return bitfield & 1 ? -value : value;
  }

  #string(): string {
    if (this.#version < 12) return this.#raw(this.#varint()).toString('utf8');
    const value = this.#object();
    return typeof value === 'string' ? value : invalid();
  }

  #object(): unknown {
    const value = this.#objectInternal();
    // A view follows its buffer.
    if (this.#tag(true) !== TAG.arrayBufferView || !types.isAnyArrayBuffer(value)) return value;
    this.#tag();
    return this.#view(value);
  }

  #objectInternal(): unknown {
    const tag = this.#tag();
    switch (tag) {
      case TAG.verifyObjectCount:
        this.#varint();
        return this.#object();
      case TAG.undefined:
        return undefined;
      case TAG.null:
        return null;
      case TAG.true:
        return true;
      case TAG.false:
        return false;
      case TAG.int32: {
        const value = this.#varint();
        return (value >>> 1) ^ -(value & 1);
      }
      case TAG.uint32:
        return this.#varint();
      case TAG.double:
        return this.#double();
      case TAG.bigint:
        return this.#bigint();
      case TAG.utf8String:
        return this.#raw(this.#varint()).toString('utf8');
      case TAG.oneByteString:
        return this.#raw(this.#varint()).toString('latin1');
      case TAG.twoByteString: {
        const length = this.#varint();
        return length % 2 === 0 ? this.#raw(length).toString('utf16le') : invalid();
      }
      case TAG.objectReference:
        return this.#objects[this.#varint()] ?? invalid();
      case TAG.beginObject: {
        const value = {};
        this.#add(value);
        if (this.#properties(value, TAG.endObject) !== this.#varint()) invalid();
        return value;
      }
      case TAG.beginSparseArray:
      case TAG.beginDenseArray:
        return this.#array(tag === TAG.beginDenseArray);
      case TAG.date:
        return this.#add(new Date(this.#double()));
      case TAG.trueObject:
      case TAG.falseObject:
        return this.#add(Object(tag === TAG.trueObject));
      case TAG.numberObject:
        return this.#add(Object(this.#double()));
      case TAG.bigintObject:
        return this.#add(Object(this.#bigint()));
      case TAG.stringObject: {
        const id = this.#nextId++;
        return this.#add(Object(this.#string()), id);
      }
      case TAG.regexp:
        return this.#regexp();
      case TAG.beginMap: {
        const map = new Map<unknown, unknown>();
        this.#add(map);
        let length = 0;
        for (; !this.#ends(TAG.endMap); length += 2) {
          const key = here(this.#object());
          map.set(key, here(this.#object()));
        }
        if (length !== this.#varint()) invalid();
        return map;
      }
      case TAG.beginSet: {
        const set = new Set<unknown>();
        this.#add(set);
        let length = 0;
        for (; !this.#ends(TAG.endSet); length++) set.add(here(this.#object()));
        if (length !== this.#varint()) invalid();
        return set;
      }
      case TAG.arrayBuffer:
      case TAG.resizableArrayBuffer: {
        const length = this.#varint();
        const max = tag === TAG.resizableArrayBuffer ? this.#varint() : undefined;
        if (max !== undefined && length > max) invalid();
        const bytes = this.#raw(length);
        const buffer = new (ArrayBuffer as new (length: number, options?: object) => ArrayBuffer)(
          length,
          max === undefined ? undefined : { maxByteLength: max },
        );
        new Uint8Array(buffer).set(bytes);
        return this.#add(buffer);
      }
      case TAG.arrayBufferTransfer:
        return this.#add(this.#transfers.get(this.#varint()) ?? invalid());
      case TAG.sharedArrayBuffer:
        throw new Error(DATA_ERROR); // Node's delegate names none
      case TAG.error:
        return this.#error();
      case TAG.hostObject:
        return this.#hostObject();
      default:
        // Before version 13 the host read every unknown tag.
        if (this.#version >= 13) return invalid();
        this.#at--;
        return this.#hostObject();
    }
  }

  #add<T extends object>(value: T, id = this.#nextId++): T {
    this.#objects[id] = value;
    return value;
  }

  /** The members up to `end`; answers their count. */
  #properties(target: object, end: number): number {
    let count = 0;
    for (; !this.#ends(end); count++) {
      const key = this.#object();
      if (typeof key !== 'string' && typeof key !== 'number') return invalid();
      const value = this.#object();
      if (Object.hasOwn(target, key)) return invalid();
      if (value instanceof LateMember) {
        value.put(target, key);
        continue;
      }
      Object.defineProperty(target, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return count;
  }

  #array(dense: boolean): unknown[] {
    const length = this.#varint();
    if (dense && length > this.#data.length - this.#at) return invalid();
    const array = this.#add(new Array<unknown>(length));
    if (dense)
      for (let i = 0; i < length; i++) {
        if (this.#ends(TAG.theHole)) continue;
        const element = this.#object();
        // Before version 11 a hole was written as undefined.
        if (element instanceof LateMember) element.put(array, i);
        else if (this.#version >= 11 || element !== undefined) array[i] = element;
      }
    const count = this.#properties(array, dense ? TAG.endDenseArray : TAG.endSparseArray);
    if (count !== this.#varint() || length !== this.#varint()) invalid();
    return array;
  }

  #regexp(): RegExp {
    const id = this.#nextId++;
    const source = this.#string();
    const bits = this.#varint();
    // An unknown bit, or both `u` and `v`.
    if (bits & ~0x1bf || (bits & 0x110) === 0x110) return invalid();
    let flags = '';
    for (let i = 0; i < REGEXP_FLAGS.length; i++) if (bits & (1 << i)) flags += REGEXP_FLAGS[i];
    return this.#add(new RegExp(source, flags), id);
  }

  #error(): Error {
    const id = this.#nextId++;
    let tag = this.#varint();
    let Ctor = Error;
    for (const name in ERROR_NAMES)
      if (ERROR_NAMES[name] === tag) {
        Ctor = (globalThis as never as Record<string, ErrorConstructor>)[name] as ErrorConstructor;
        tag = this.#varint();
      }
    let message: string | undefined;
    if (tag === ERROR_TAG.message) {
      message = this.#string();
      tag = this.#varint();
    }
    let stack: string | undefined;
    if (tag === ERROR_TAG.stack) {
      stack = this.#string();
      tag = this.#varint();
    }
    const error = this.#add(new Ctor(message), id);
    error.stack = stack;
    if (tag === ERROR_TAG.cause) {
      const value = here(this.#object());
      Object.defineProperty(error, 'cause', { value, writable: true, configurable: true });
      tag = this.#varint();
    }
    return tag === ERROR_TAG.end ? error : invalid();
  }

  #view(buffer: ArrayBufferLike): ArrayBufferView {
    const Ctor = viewConstructor(this.#varint());
    const offset = this.#varint();
    const length = this.#varint();
    if (offset + length > buffer.byteLength) return invalid();
    const flags = this.#version >= 14 || this.#brokenVersion13 ? this.#varint() : 0;
    const size = Ctor?.BYTES_PER_ELEMENT ?? 1;
    const { resizable = false } = buffer as { resizable?: boolean };
    if (
      Ctor === undefined ||
      offset % size !== 0 ||
      length % size !== 0 ||
      resizable !== ((flags & VIEW_BACKED_BY_RAB) !== 0)
    )
      return invalid();
    // Bit 0: the view tracks its buffer's length.
    return this.#add(
      flags & 1
        ? new (Ctor as new (buffer: ArrayBufferLike, offset: number) => ArrayBufferView)(
            buffer,
            offset,
          )
        : new Ctor(buffer, offset, length / size),
    );
  }

  #hostObject(): object {
    const id = this.#nextId++;
    const read = (this as unknown as Delegate)._readHostObject;
    if (typeof read !== 'function') throw new Error(DATA_ERROR);
    const value: unknown = read.call(this);
    if ((typeof value !== 'object' || value === null) && typeof value !== 'function')
      throw new TypeError('readHostObject must return an object');
    return this.#add(value, id);
  }

  /** `read` as Node's own method runs it: invalid data is `<name>() failed`. */
  #checked<T>(name: string, read: () => T): T {
    try {
      return read();
    } catch (error) {
      throw error === INVALID ? new Error(`${name}() failed`) : error;
    }
  }

  readHeader(): true {
    if (this.#data[this.#at] === TAG.version) {
      this.#at++;
      try {
        this.#version = this.#varint();
      } catch {
        // cut short: version 0
      }
    }
    if (this.#version < OLDEST || this.#version > VERSION)
      throw new Error('Unable to deserialize cloned data due to invalid or unsupported version.');
    return true;
  }

  readValue(): unknown {
    const start = this.#at;
    try {
      const value = here(this.#object());
      // Without a header V8 reads its oldest format, where the whole buffer is one value.
      return this.#version > 0 || this.#at === this.#data.length ? value : invalid();
    } catch (error) {
      if (error !== INVALID) throw error;
      if (this.#version !== 13 || this.#brokenVersion13) throw new Error(DATA_ERROR);
      this.#brokenVersion13 = true;
      this.#at = start;
      return this.readValue();
    }
  }

  getWireFormatVersion(): number {
    return this.#version;
  }

  transferArrayBuffer(id: number, buffer: ArrayBufferLike): void {
    const key = +id >>> 0;
    if (!types.isAnyArrayBuffer(buffer))
      throw argumentType('arrayBuffer must be an ArrayBuffer or SharedArrayBuffer');
    this.#transfers.set(key, buffer);
  }

  readUint32(): number {
    return this.#checked('ReadUint32', () => this.#varint());
  }

  readUint64(): [high: number, low: number] {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = this.#data[this.#at];
      if (byte === undefined) throw new Error('ReadUint64() failed');
      if (shift >= 64n) break;
      this.#at++;
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) break;
    }
    return [Number((value >> 32n) & 0xffffffffn), Number(value & 0xffffffffn)];
  }

  readDouble(): number {
    return this.#checked('ReadDouble', () => this.#double());
  }

  _readRawBytes(length: number): number {
    const start = this.#at;
    this.#checked('ReadRawBytes', () => this.#raw(Math.trunc(+length)));
    return start;
  }
}
