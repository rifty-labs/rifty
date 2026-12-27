/**
 * The messages of one direction of a split `MessagePort` pair as bytes in shared memory, for
 * `receiveMessageOnPort` (ADR-0653): a browser has no synchronous port read. One writer (an end's
 * thread), one reader (the other end's), no lock: each word has one writer, bar `CLOSED`. All it knows
 * lies here, so an end that moves on takes it along.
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
/** Bytes of records written; by the writer. */
const WRITTEN = 5;
/** `'message'` events that came, those of messages already taken too; by the reader, or by the writer for one that never will. */
const DELIVERED = 6;
const HEADER_BYTES = 28;
const MAX_BYTES = HEADER_BYTES + (1 << 26);
const GROWTH = 1 << 16;
/** The length word of a message bytes cannot carry. */
const OPAQUE = -1;

interface GrowableSharedArrayBuffer extends SharedArrayBuffer {
  readonly growable: boolean;
  readonly maxByteLength: number;
  grow(byteLength: number): void;
}

/** Logs, two a pair. A tab holds some 16 000; a refusal costs the engine several full collections: the next ones do not ask. */
const REST = 1000;
let resting = 0;

/** `null` = the host has no growable shared memory, or had no room to reserve it. */
export function createPortLog(maxBytes = MAX_BYTES): SharedArrayBuffer | null {
  const Ctor = globalThis.SharedArrayBuffer as unknown as
    | (new (
        bytes: number,
        options: { maxByteLength: number },
      ) => GrowableSharedArrayBuffer)
    | undefined;
  if (Ctor === undefined || (resting > 0 && resting-- > 0)) return null;
  try {
    const buffer = new Ctor(HEADER_BYTES, { maxByteLength: maxBytes });
    return buffer.growable === true ? buffer : null;
  } catch {
    resting = REST;
    return null;
  }
}

/** A record's place after `count` bytes: 64 MiB divides the count's own 2^32. */
const placeOf = (buffer: GrowableSharedArrayBuffer, count: number): number =>
  HEADER_BYTES + ((count >>> 0) % (buffer.maxByteLength - HEADER_BYTES));

const recordBytes = (length: number): number => 4 + ((Math.max(length, 0) + 3) & ~3);

export class PortLogWriter {
  readonly #buffer: GrowableSharedArrayBuffer;
  readonly #head: Int32Array;

  constructor(readonly buffer: SharedArrayBuffer) {
    this.#buffer = buffer as GrowableSharedArrayBuffer;
    this.#head = new Int32Array(buffer, 0, HEADER_BYTES / 4);
  }

  /** A message's bytes in parts; `null`: bytes cannot carry it. Call before it is posted on the port itself. */
  append(...parts: (Uint8Array | null)[]): void {
    const head = this.#head;
    if (Atomics.load(head, CLOSED) === 1) return;
    const posted = Atomics.load(head, POSTED);
    if (Atomics.load(head, TAKEN) === posted) {
      head[WRITTEN] = 0;
      Atomics.store(head, READ, 0);
      Atomics.store(head, GAP, 0);
    }
    if (Atomics.load(head, GAP) === 0 && !this.#write(parts)) Atomics.store(head, GAP, posted + 1);
    Atomics.add(head, POSTED, 1);
  }

  /**
   * The port refused what was just written. The reader may have taken it: then its event, which never comes,
   * counts as come. Nothing more is written.
   */
  undo(): void {
    const posted = Atomics.sub(this.#head, POSTED, 1) - 1;
    if (Atomics.load(this.#head, TAKEN) > posted) {
      Atomics.add(this.#head, POSTED, 1);
      Atomics.add(this.#head, DELIVERED, 1);
    }
    this.end();
  }

  /** The port went out of sight: what it posts there has no record. */
  end(): void {
    Atomics.compareExchange(this.#head, GAP, 0, Atomics.load(this.#head, POSTED) + 1);
    Atomics.store(this.#head, CLOSED, 1);
  }

  #write(parts: readonly (Uint8Array | null)[]): boolean {
    const buffer = this.#buffer;
    const head = this.#head;
    const written = head[WRITTEN] as number;
    const max = buffer.maxByteLength;
    const length = parts.reduce((sum: number, part) => sum + (part?.length ?? 0), 0);
    const size = recordBytes(length);
    const unread = (written - Atomics.load(head, READ)) | 0;
    if (unread + size > max - HEADER_BYTES) return false;
    const at = placeOf(buffer, written);
    const end = Math.min(at + size, max);
    if (end > buffer.byteLength) {
      try {
        // Copies nothing: small ones double, a port that says one word keeps a page.
        buffer.grow(Math.min(end + Math.min(end, GROWTH), max));
      } catch {
        return false; // no memory to commit
      }
    }
    new Int32Array(buffer, at, 1)[0] = parts[0] === null ? OPAQUE : length;
    const ring = new Uint8Array(buffer);
    let to = at + 4;
    for (const part of parts) {
      if (part === null) break;
      const cut = Math.min(part.length, max - to); // the rest is at the ring's start
      ring.set(part.subarray(0, cut), to);
      ring.set(part.subarray(cut), HEADER_BYTES);
      to = cut < part.length ? HEADER_BYTES + part.length - cut : to + cut;
    }
    head[WRITTEN] = (written + size) | 0;
    return true;
  }
}

/** `none`: nothing unread. `gap`: no record (no room, or the port moved on). */
export type PortLogRead = Uint8Array | 'none' | 'opaque' | 'gap';

export class PortLogReader {
  readonly #buffer: GrowableSharedArrayBuffer;
  readonly #head: Int32Array;

  constructor(readonly buffer: SharedArrayBuffer) {
    this.#buffer = buffer as GrowableSharedArrayBuffer;
    this.#head = new Int32Array(buffer, 0, HEADER_BYTES / 4);
  }

  /** Nothing is unread, nor was anything left out. */
  get empty(): boolean {
    return this.#next() === 'none';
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

  /** A `'message'` event came. `false`: its message was taken already. Otherwise it is the oldest unread one, now taken. */
  delivered(): boolean {
    const count = Atomics.add(this.#head, DELIVERED, 1) + 1;
    if (count <= Atomics.load(this.#head, TAKEN)) return false;
    const length = this.#next();
    this.#consume(typeof length === 'number' ? length : null);
    return true;
  }

  close(): void {
    Atomics.store(this.#head, CLOSED, 1);
  }

  #at(): number {
    return placeOf(this.#buffer, Atomics.load(this.#head, READ));
  }

  #next(): number | 'none' | 'gap' {
    const head = this.#head;
    const taken = Atomics.load(head, TAKEN);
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
