/**
 * The messages of one direction of a split `MessagePort` pair as bytes in shared memory, for
 * `receiveMessageOnPort` (ADR-0653): a browser has no synchronous port read. One writer (the moved
 * end's thread), one reader (the kept end's), no lock: each word has one writer, bar `CLOSED`.
 *
 * Reserved at 64 MiB (more is GC pressure: ADR-0628 §Limit), committed as messages come: the first
 * one grows it. Read to its end it is written from its start again, so only unread bytes count.
 */

/** Messages written; by the writer, after their bytes. */
const POSTED = 0;
/** Messages consumed, synchronously or by a `'message'` event; by the reader. */
const TAKEN = 1;
/** Rewinds; by the writer, only while everything is consumed. */
const EPOCH = 2;
/** The first message with no record (1-based; 0 = none): the ones after it have none either. */
const GAP = 3;
/** The reader left. */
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

const recordBytes = (length: number): number => 4 + ((Math.max(length, 0) + 3) & ~3);

export class PortLogWriter {
  readonly #buffer: GrowableSharedArrayBuffer;
  readonly #head: Int32Array;
  #tail = HEADER_BYTES;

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
      this.#tail = HEADER_BYTES;
      Atomics.store(head, GAP, 0);
      Atomics.add(head, EPOCH, 1);
    }
    if (Atomics.load(head, GAP) === 0 && !this.#write(bytes)) Atomics.store(head, GAP, posted + 1);
    Atomics.add(head, POSTED, 1);
  }

  /** The port moves on to another thread: what it posts there has no record. */
  end(): void {
    Atomics.compareExchange(this.#head, GAP, 0, Atomics.load(this.#head, POSTED) + 1);
  }

  #write(bytes: Uint8Array | null): boolean {
    const at = this.#tail;
    const end = at + recordBytes(bytes?.length ?? 0);
    if (end > this.#buffer.maxByteLength) return false;
    if (end > this.#buffer.byteLength) {
      try {
        this.#buffer.grow(
          Math.min(Math.max(end, this.#buffer.byteLength * 2), this.#buffer.maxByteLength),
        );
      } catch {
        return false; // no memory to commit
      }
    }
    new Int32Array(this.#buffer, at, 1)[0] = bytes?.length ?? OPAQUE;
    if (bytes !== null) new Uint8Array(this.#buffer, at + 4, bytes.length).set(bytes);
    this.#tail = end;
    return true;
  }
}

/** `none`: nothing unread. `gap`: no record (no room, or the port moved on). */
export type PortLogRead = Uint8Array | 'none' | 'opaque' | 'gap';

export class PortLogReader {
  readonly #buffer: SharedArrayBuffer;
  readonly #head: Int32Array;
  #epoch = 0;
  #at = HEADER_BYTES;

  constructor(buffer: SharedArrayBuffer) {
    this.#buffer = buffer;
    this.#head = new Int32Array(buffer, 0, HEADER_BYTES / 4);
  }

  get taken(): number {
    return Atomics.load(this.#head, TAKEN);
  }

  /** The oldest unread message; it is consumed only if its bytes are here. */
  take(): PortLogRead {
    const length = this.#next();
    if (typeof length !== 'number') return length;
    if (length === OPAQUE) return 'opaque';
    // A copy: its place is written again once everything is consumed.
    const bytes = new Uint8Array(length);
    bytes.set(new Uint8Array(this.#buffer, this.#at + 4, length));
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

  #next(): number | 'none' | 'gap' {
    const head = this.#head;
    const taken = this.taken;
    if (Atomics.load(head, POSTED) === taken)
      return Atomics.load(head, GAP) === taken + 1 ? 'gap' : 'none';
    const epoch = Atomics.load(head, EPOCH);
    if (epoch !== this.#epoch) {
      this.#epoch = epoch;
      this.#at = HEADER_BYTES;
    }
    const gap = Atomics.load(head, GAP);
    if (gap !== 0 && gap <= taken + 1) return 'gap';
    return new Int32Array(this.#buffer, this.#at, 1)[0] as number;
  }

  #consume(length: number | null): void {
    if (length !== null) this.#at += recordBytes(length);
    Atomics.add(this.#head, TAKEN, 1);
  }
}
