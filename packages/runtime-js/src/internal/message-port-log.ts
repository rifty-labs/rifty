/**
 * The messages of one direction of a split `MessagePort` pair as bytes in shared memory, for
 * `receiveMessageOnPort` (ADR-0653): a browser has no synchronous port read. One writer (the moved
 * end's thread), one reader (the kept end's), no lock: each word has one writer, bar `CLOSED`.
 *
 * Reserved at 64 MiB (more is GC pressure: ADR-0628 §Limit), committed as messages come: the first
 * one grows it. A ring: what is read is written over, so only unread bytes count.
 */

/** Messages written; by the writer, after their bytes. */
const POSTED = 0;
/** Messages consumed, synchronously or by a `'message'` event; by the reader. */
const TAKEN = 1;
/** Bytes of records consumed; by the reader, or by the writer while everything is. */
const READ = 2;
/** The first message with no record (1-based; 0 = none): the ones after it have none either. */
const GAP = 3;
/** The reader left, or the writer's port did: nobody reads the other's word any more. */
const CLOSED = 4;
const HEADER_BYTES = 20;
const MAX_BYTES = HEADER_BYTES + (1 << 26);
/** The length word of a message bytes cannot carry. */
const OPAQUE = -1;

interface GrowableSharedArrayBuffer extends SharedArrayBuffer {
  readonly growable: boolean;
  readonly maxByteLength: number;
  grow(byteLength: number): void;
}

/** `null` = the host has no growable shared memory. */
export function createPortLog(maxBytes = MAX_BYTES): SharedArrayBuffer | null {
  const Ctor = globalThis.SharedArrayBuffer as unknown as
    | (new (
        bytes: number,
        options: { maxByteLength: number },
      ) => GrowableSharedArrayBuffer)
    | undefined;
  if (Ctor === undefined) return null;
  const buffer = new Ctor(HEADER_BYTES, { maxByteLength: maxBytes });
  return buffer.growable === true ? buffer : null;
}

/** A record's place after `count` bytes: 64 MiB divides the count's own 2^32. */
const placeOf = (buffer: GrowableSharedArrayBuffer, count: number): number =>
  HEADER_BYTES + ((count >>> 0) % (buffer.maxByteLength - HEADER_BYTES));

const recordBytes = (length: number): number => 4 + ((Math.max(length, 0) + 3) & ~3);

export class PortLogWriter {
  readonly #buffer: GrowableSharedArrayBuffer;
  readonly #head: Int32Array;
  /** Bytes of records written. */
  #written = 0;

  constructor(buffer: SharedArrayBuffer) {
    this.#buffer = buffer as GrowableSharedArrayBuffer;
    this.#head = new Int32Array(buffer, 0, HEADER_BYTES / 4);
  }

  /** `null`: a message bytes cannot carry. Call before the message is posted on the port itself. */
  append(bytes: Uint8Array | null): void {
    const head = this.#head;
    if (Atomics.load(head, CLOSED) === 1) return;
    const posted = Atomics.load(head, POSTED);
    if (Atomics.load(head, TAKEN) === posted) {
      this.#written = 0;
      Atomics.store(head, READ, 0);
      Atomics.store(head, GAP, 0);
    }
    if (Atomics.load(head, GAP) === 0 && !this.#write(bytes)) Atomics.store(head, GAP, posted + 1);
    Atomics.add(head, POSTED, 1);
  }

  /** The port moves on to another thread: what it posts there has no record. */
  end(): void {
    Atomics.compareExchange(this.#head, GAP, 0, Atomics.load(this.#head, POSTED) + 1);
    Atomics.store(this.#head, CLOSED, 1);
  }

  #write(bytes: Uint8Array | null): boolean {
    const buffer = this.#buffer;
    const max = buffer.maxByteLength;
    const size = recordBytes(bytes?.length ?? 0);
    const unread = (this.#written - Atomics.load(this.#head, READ)) | 0;
    if (unread + size > max - HEADER_BYTES) return false;
    const at = placeOf(buffer, this.#written);
    const end = Math.min(at + size, max);
    if (end > buffer.byteLength) {
      try {
        buffer.grow(Math.min(Math.max(end, buffer.byteLength * 2), max));
      } catch {
        return false; // no memory to commit
      }
    }
    new Int32Array(buffer, at, 1)[0] = bytes?.length ?? OPAQUE;
    if (bytes !== null) {
      const cut = Math.min(bytes.length, max - at - 4); // the rest is at the ring's start
      const ring = new Uint8Array(buffer);
      ring.set(bytes.subarray(0, cut), at + 4);
      ring.set(bytes.subarray(cut), HEADER_BYTES);
    }
    this.#written = (this.#written + size) | 0;
    return true;
  }
}

/** `none`: nothing unread. `gap`: no record (no room, or the port moved on). */
export type PortLogRead = Uint8Array | 'none' | 'opaque' | 'gap';

export class PortLogReader {
  readonly #buffer: GrowableSharedArrayBuffer;
  readonly #head: Int32Array;

  constructor(buffer: SharedArrayBuffer) {
    this.#buffer = buffer as GrowableSharedArrayBuffer;
    this.#head = new Int32Array(buffer, 0, HEADER_BYTES / 4);
  }

  get taken(): number {
    return Atomics.load(this.#head, TAKEN);
  }

  get closed(): boolean {
    return Atomics.load(this.#head, CLOSED) === 1;
  }

  /** The oldest unread message; it is consumed only if its bytes are here. */
  take(): PortLogRead {
    const length = this.#next();
    if (typeof length !== 'number') return length;
    if (length === OPAQUE) return 'opaque';
    // A copy: its place is written over once consumed.
    const bytes = new Uint8Array(length);
    const at = this.#at() + 4;
    const cut = Math.min(length, this.#buffer.maxByteLength - at);
    bytes.set(new Uint8Array(this.#buffer, at, cut));
    bytes.set(new Uint8Array(this.#buffer, HEADER_BYTES, length - cut), cut);
    this.#consume(length);
    return bytes;
  }

  /** The oldest unread message arrived as a `'message'` event. */
  skip(): void {
    const length = this.#next();
    this.#consume(typeof length === 'number' ? length : null);
  }

  close(): void {
    Atomics.store(this.#head, CLOSED, 1);
  }

  #at(): number {
    return placeOf(this.#buffer, Atomics.load(this.#head, READ));
  }

  #next(): number | 'none' | 'gap' {
    const head = this.#head;
    const taken = this.taken;
    if (Atomics.load(head, POSTED) === taken)
      return Atomics.load(head, GAP) === taken + 1 ? 'gap' : 'none';
    const gap = Atomics.load(head, GAP);
    if (gap !== 0 && gap <= taken + 1) return 'gap';
    return new Int32Array(this.#buffer, this.#at(), 1)[0] as number;
  }

  #consume(length: number | null): void {
    if (length !== null) Atomics.add(this.#head, READ, recordBytes(length));
    Atomics.add(this.#head, TAKEN, 1);
  }
}
