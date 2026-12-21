/**
 * Compact binary codec for `sqlite.db` RPC requests and replies.
 * Avoids JSON/base64 inflation on BLOB (`Uint8Array`) parameters and rows.
 */

const TAG_UNDEFINED = 0;
const TAG_NULL = 1;
const TAG_FALSE = 2;
const TAG_TRUE = 3;
const TAG_INT32 = 4;
const TAG_FLOAT64 = 5;
const TAG_STRING = 6;
const TAG_BYTES = 7;
const TAG_ARRAY = 8;
const TAG_OBJECT = 9;

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder('utf-8');

class Writer {
  private buf: Uint8Array;
  private view: DataView;
  private pos = 0;

  constructor(initial = 256) {
    this.buf = new Uint8Array(initial);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extra: number): void {
    const need = this.pos + extra;
    if (need <= this.buf.byteLength) return;
    let next = this.buf.byteLength * 2;
    while (next < need) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(this.buf.subarray(0, this.pos));
    this.buf = grown;
    this.view = new DataView(grown.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.pos++] = v;
  }

  i32(v: number): void {
    this.ensure(4);
    this.view.setInt32(this.pos, v, true);
    this.pos += 4;
  }

  u32(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.pos, v, true);
    this.pos += 4;
  }

  f64(v: number): void {
    this.ensure(8);
    this.view.setFloat64(this.pos, v, true);
    this.pos += 8;
  }

  raw(bytes: Uint8Array): void {
    this.ensure(bytes.byteLength);
    this.buf.set(bytes, this.pos);
    this.pos += bytes.byteLength;
  }

  str(s: string): void {
    const encoded = ENCODER.encode(s);
    this.u32(encoded.byteLength);
    this.raw(encoded);
  }

  write(v: unknown): void {
    if (v === undefined) {
      this.u8(TAG_UNDEFINED);
      return;
    }
    if (v === null) {
      this.u8(TAG_NULL);
      return;
    }
    if (typeof v === 'boolean') {
      this.u8(v ? TAG_TRUE : TAG_FALSE);
      return;
    }
    if (typeof v === 'number') {
      if ((v | 0) === v && !Object.is(v, -0)) {
        this.u8(TAG_INT32);
        this.i32(v);
      } else {
        this.u8(TAG_FLOAT64);
        this.f64(v);
      }
      return;
    }
    if (typeof v === 'string') {
      this.u8(TAG_STRING);
      this.str(v);
      return;
    }
    if (v instanceof Uint8Array) {
      this.u8(TAG_BYTES);
      this.u32(v.byteLength);
      this.raw(v);
      return;
    }
    if (Array.isArray(v)) {
      this.u8(TAG_ARRAY);
      this.u32(v.length);
      for (let i = 0; i < v.length; i++) this.write(v[i]);
      return;
    }
    if (typeof v === 'object') {
      const entries = Object.entries(v as Record<string, unknown>);
      this.u8(TAG_OBJECT);
      this.u32(entries.length);
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]!;
        this.str(entry[0]);
        this.write(entry[1]);
      }
      return;
    }
    throw new TypeError(`sqlite-db-codec: unsupported value type ${typeof v}`);
  }

  finish(): Uint8Array {
    return this.buf.subarray(0, this.pos);
  }
}

class Reader {
  private readonly view: DataView;
  private pos = 0;

  constructor(private readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  private u8(): number {
    return this.buf[this.pos++]!;
  }

  private i32(): number {
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }

  private u32(): number {
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  private f64(): number {
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  private str(): string {
    const len = this.u32();
    const slice = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return DECODER.decode(slice);
  }

  read(): unknown {
    const tag = this.u8();
    switch (tag) {
      case TAG_UNDEFINED:
        return undefined;
      case TAG_NULL:
        return null;
      case TAG_FALSE:
        return false;
      case TAG_TRUE:
        return true;
      case TAG_INT32:
        return this.i32();
      case TAG_FLOAT64:
        return this.f64();
      case TAG_STRING:
        return this.str();
      case TAG_BYTES: {
        const len = this.u32();
        const out = new Uint8Array(len);
        out.set(this.buf.subarray(this.pos, this.pos + len));
        this.pos += len;
        return out;
      }
      case TAG_ARRAY: {
        const len = this.u32();
        const arr = new Array<unknown>(len);
        for (let i = 0; i < len; i++) arr[i] = this.read();
        return arr;
      }
      case TAG_OBJECT: {
        const len = this.u32();
        const obj: Record<string, unknown> = {};
        for (let i = 0; i < len; i++) {
          const key = this.str();
          obj[key] = this.read();
        }
        return obj;
      }
      default:
        throw new TypeError(`sqlite-db-codec: unknown tag ${tag}`);
    }
  }
}

export function encodeSqliteDbFrame(value: unknown): Uint8Array {
  const writer = new Writer();
  writer.write(value);
  return writer.finish();
}

export function decodeSqliteDbFrame(bytes: Uint8Array): unknown {
  return new Reader(bytes).read();
}
