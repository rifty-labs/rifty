/**
 * One terminal's line discipline (ADR-0619): a Linux PTY's defaults with IUTF8 when cooked
 * ({@link CookedInput}: what keys do), every byte passed when raw. This file holds the input
 * until readers take it through {@link StdinReader.read}, and acks its writers.
 */
import type { StdinState } from '@riftydev/io';
import { type CookedAnswer, CookedInput } from './cooked-input.ts';
import type { StdinReader } from './types.ts';

export interface TerminalLineDisciplineHooks {
  /** Echo to the terminal itself, never to a redirected stdout. */
  echo(text: string): void;
  /** INTR or QUIT with ISIG: the signal for the foreground programs. */
  signal(signal: 'SIGINT' | 'SIGQUIT'): void;
  /** A special character rifty does not implement; the byte is consumed. */
  refuse(message: string): void;
}

const STOP = 0x13;
const SUSP = 0x1a;
const QUIT = 0x1c;
/**
 * Input held for the program, in slots (a byte, or the EOF mark a `^D` leaves),
 * released or still on the canonical line: past this a write is not acked until
 * reads bring it back. The one buffer: a child's fd 0 takes bytes only when it reads.
 */
const INPUT_BOUND = 65_536;
/** libuv's read size: one read returns at most this many bytes. */
const READ_SIZE = 65_536;

const UNSUPPORTED: Readonly<Record<number, string>> = {
  [SUSP]: '^Z (job control)',
  [STOP]: '^S (output flow control)',
};

const NUL_BYTE = new Uint8Array(1);
const NOTHING = new Uint8Array(0);

function concat(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0] as Uint8Array;
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

/** Released input; `eof`: a `^D` ended it (an EOF mark, one slot). */
interface Released {
  readonly bytes: Uint8Array;
  readonly eof: boolean;
}

interface Reader {
  readonly limit: number;
  readonly deliver: (chunk: Uint8Array | null) => void;
}

export class TerminalLineDiscipline implements StdinReader {
  readonly #hooks: TerminalLineDisciplineHooks;
  #raw = false;
  readonly #ready: Released[] = [];
  /** Slots in `#ready`. */
  #readySlots = 0;
  readonly #readers: Reader[] = [];
  readonly #waitingAcks: Array<(error?: Error) => void> = [];
  readonly #cooked = new CookedInput();
  #ended = false;
  /** The input end's slot, held until a reader takes its EOF. */
  #endSlot = 0;
  #aborted: Error | null = null;
  readonly #encoder = new TextEncoder();
  readonly #decoder = new TextDecoder();

  /**
   * `typedAhead`: input typed before this run that the prompt left (bash after readline):
   * one line for a cooked read, unechoed (echoed when typed).
   */
  constructor(hooks: TerminalLineDisciplineHooks, typedAhead?: Uint8Array) {
    this.#hooks = hooks;
    if (typedAhead === undefined || typedAhead.length === 0) return;
    this.#raw = true;
    this.#release(typedAhead.slice(), false);
    this.setRaw(false);
  }

  get raw(): boolean {
    return this.#raw;
  }

  /** Slots held for the program: released and unread, the line being typed, the input end. */
  get unread(): number {
    return this.#readySlots + this.#cooked.pending + this.#endSlot;
  }

  /**
   * `tty.ReadStream#setRawMode`. Raw releases the line being typed. A switch joins unread
   * input into one run of bytes, an EOF mark as NUL; back in cooked mode that run is one
   * line, a trailing NUL dropped by the read (Node under a PTY).
   */
  setRaw(raw: boolean): void {
    if (raw === this.#raw) return;
    this.#raw = raw;
    const line = raw ? this.#cooked.take() : NOTHING;
    if (line.length > 0) this.#ready.push({ bytes: line, eof: false });
    if (this.#ready.length === 0) return;
    const run = concat(
      this.#ready.map(({ bytes, eof }) => (eof ? concat([bytes, NUL_BYTE]) : bytes)),
    );
    const eof = !raw && run[run.length - 1] === 0;
    this.#ready.splice(0, this.#ready.length, { bytes: eof ? run.subarray(0, -1) : run, eof });
    this.#readySlots = run.length;
    this.#serve();
  }

  /** Terminal output passed through: it moves the column typed keys start at. */
  noteOutput(text: string): void {
    this.#cooked.printed(this.#encoder.encode(text));
  }

  /**
   * Keys from the terminal, acked once accepted, not once read: a pty master
   * write returns before the reader reads (ADR-0619 evidence write-ack.txt).
   * While {@link unread} is past {@link INPUT_BOUND} the writer waits, as on a
   * full pty; acks stay in write order. `false` once input is closed.
   */
  write(data: Uint8Array, ack: (error?: Error) => void): boolean {
    if (this.#ended || this.#aborted) return false;
    if (this.#raw) {
      if (data.length > 0) this.#release(new Uint8Array(data), false);
    } else {
      for (const answer of this.#cooked.type(data)) {
        this.#act(answer);
        if (this.#aborted && answer.kind !== 'echo') {
          ack(this.#aborted); // its own INTR or QUIT ended the input
          return true;
        }
      }
    }
    this.#waitingAcks.push(ack);
    this.#settle();
    return true;
  }

  /**
   * Explicit input end, through the same account: the pending line is released
   * as a `^D` would, then readers drain and see EOF forever.
   */
  end(ack: (error?: Error) => void): void {
    if (this.#aborted) {
      ack(this.#aborted);
      return;
    }
    if (!this.#ended) {
      const line = this.#cooked.take();
      if (line.length > 0) this.#release(line, false);
      this.#endSlot = 1;
    }
    this.#ended = true;
    this.#waitingAcks.push(ack);
    this.#settle();
    this.#serve();
  }

  /**
   * Run end: what no reader took, as the next prompt reads it (bash's readline under a PTY):
   * released lines, an EOF mark as NUL, the line being typed; raw bytes as typed.
   * Held writes are acked: their bytes are handed on.
   */
  takeUnread(): Uint8Array {
    const parts = this.#ready.map(({ bytes, eof }) => (eof ? concat([bytes, NUL_BYTE]) : bytes));
    const line = this.#cooked.take();
    if (line.length > 0) parts.push(line);
    this.#ready.length = 0;
    this.#readySlots = 0;
    this.#settle();
    return parts.length === 0 ? NOTHING : concat(parts).slice();
  }

  abort(error: Error): void {
    if (this.#aborted) return;
    this.#aborted = error;
    this.#ended = true;
    this.#ready.length = 0;
    this.#readySlots = 0;
    this.#cooked.take();
    this.#endSlot = 0;
    for (const ack of this.#waitingAcks.splice(0)) ack(error);
    for (const reader of this.#readers.splice(0)) reader.deliver(null);
  }

  /** Acks in write order while the account is within the bound (a re-entrant write queues behind). */
  #settle(): void {
    while (this.#waitingAcks.length > 0 && this.unread <= INPUT_BOUND) {
      this.#waitingAcks.shift()?.();
    }
  }

  /**
   * An aborted `signal` withdraws the read: no input goes to a reader that left.
   * `length`: the reader's buffer (it takes at most that; the rest stays for the next read).
   */
  read(signal?: AbortSignal, length = READ_SIZE): Promise<Uint8Array | null> {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve(null);
      const reader = {
        limit: Math.max(1, Math.min(length, READ_SIZE)),
        deliver: (chunk: Uint8Array | null): void => {
          signal?.removeEventListener('abort', withdraw);
          resolve(chunk);
        },
      };
      const withdraw = (): void => {
        const at = this.#readers.indexOf(reader);
        if (at >= 0) this.#readers.splice(at, 1);
        resolve(null);
      };
      signal?.addEventListener('abort', withdraw, { once: true });
      this.#readers.push(reader);
      this.#serve();
    });
  }

  ready(): StdinState {
    if (this.#ready.length > 0) return 'data';
    return this.#ended ? 'end' : 'none';
  }

  #serve(): void {
    while (this.#readers.length > 0) {
      const reader = this.#readers[0] as Reader;
      let chunk: Uint8Array | null;
      if (this.#ready.length > 0) chunk = this.#take(reader.limit);
      else if (this.#ended) {
        chunk = null;
        if (this.#endSlot > 0) {
          this.#endSlot = 0;
          this.#settle();
        }
      } else return;
      this.#readers.shift();
      reader.deliver(chunk);
    }
  }

  /**
   * A canonical read takes one line (an empty `^D` line reads as EOF); a
   * non-canonical read takes what is ready. Either takes at most `limit` bytes.
   */
  #take(limit: number): Uint8Array | null {
    if (!this.#raw) {
      const { bytes, eof } = this.#ready[0] as Released;
      if (bytes.length > limit) {
        this.#ready[0] = { bytes: bytes.subarray(limit), eof };
        this.#taken(limit);
        return bytes.subarray(0, limit);
      }
      this.#ready.shift();
      this.#taken(bytes.length + (eof ? 1 : 0));
      return eof && bytes.length === 0 ? null : bytes;
    }
    const parts: Uint8Array[] = [];
    let length = 0;
    while (this.#ready.length > 0 && length < limit) {
      const { bytes } = this.#ready.shift() as Released;
      const room = limit - length;
      if (bytes.length > room) this.#ready.unshift({ bytes: bytes.subarray(room), eof: false });
      const part = bytes.subarray(0, room);
      parts.push(part);
      length += part.length;
    }
    this.#taken(length);
    return concat(parts);
  }

  #taken(slots: number): void {
    this.#readySlots -= slots;
    this.#settle();
  }

  #release(bytes: Uint8Array, eof: boolean): void {
    this.#ready.push({ bytes, eof });
    this.#readySlots += bytes.length + (eof ? 1 : 0);
    this.#serve();
  }

  #act(answer: CookedAnswer): void {
    switch (answer.kind) {
      case 'echo':
        this.#echo(answer.bytes);
        return;
      case 'input':
        this.#release(answer.bytes, answer.ended);
        return;
      case 'signal':
        this.#echo(answer.echo);
        this.#ready.length = 0;
        this.#readySlots = 0;
        this.#settle();
        this.#hooks.signal(answer.key === QUIT ? 'SIGQUIT' : 'SIGINT');
        return;
      case 'refused':
        this.#hooks.refuse(`rifty: terminal ${UNSUPPORTED[answer.key]} is not supported\r\n`);
    }
  }

  #echo(bytes: Uint8Array): void {
    // Streaming: a lead byte waits for its continuation, as the emulator does.
    const text = this.#decoder.decode(bytes, { stream: true });
    if (text) this.#hooks.echo(text);
  }
}
