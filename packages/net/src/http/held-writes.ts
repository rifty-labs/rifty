import { type OwnSocketExchange, deferTick, getDefaultHighWaterMark } from '@riftydev/io';

export type Told = ((err?: Error) => void) | undefined;
type Pass = (bytes: Uint8Array, told: Told) => void;

/** How a request's writing stands, for the members it has of `OutgoingMessage`. */
export interface RequestOutput {
  readonly own: OwnSocketExchange | null;
  readonly held: HeldWrites;
  /** Body bytes the connection has not taken. */
  readonly queued: number;
  readonly needDrain: boolean;
  record(method: 'cork' | 'uncork'): void;
  readonly pass: Pass;
}

/** `_storeHeader`: whether a request with this head sends its body in chunks. */
export function sendsChunks(wire: [string, string][], byDefault: boolean): boolean {
  const has = (what: string) => wire.some(([name]) => name.toLowerCase() === what);
  return has('transfer-encoding') || (byDefault && !has('content-length'));
}

/** What a request writes between `cork()` and `uncork()`: it leaves as one piece. */
export class HeldWrites {
  /** `kCorked`: below zero after an `uncork()` without its `cork()`, as in Node. */
  corked = 0;
  /** The body goes in chunks: Node's message holds them itself, with a length its socket does. */
  chunked = false;
  length = 0;
  #pieces: Uint8Array[] = [];
  #told: Told[] = [];

  /** The message holds on any count but zero, a socket only while corked. */
  get holds(): boolean {
    return this.chunked ? this.corked !== 0 : this.corked > 0;
  }

  get full(): boolean {
    return this.length >= getDefaultHighWaterMark(false);
  }

  add(bytes: Uint8Array, told?: Told): boolean {
    this.#pieces.push(bytes);
    this.#told.push(told);
    this.length += bytes.byteLength;
    return !this.full;
  }

  /** `end(last)` uncorks: `last` leaves with what is held. `false`: nothing is. */
  end(pass: Pass, last: Uint8Array | undefined): boolean {
    this.corked = 0;
    return this.release(pass, last);
  }

  release(pass: Pass, last?: Uint8Array): boolean {
    const pieces = this.#pieces;
    if (!pieces.length) return false;
    if (last) this.add(last);
    const whole = new Uint8Array(this.length);
    let at = 0;
    for (const piece of pieces) {
      whole.set(piece, at);
      at += piece.byteLength;
    }
    pass(whole, this.#take());
    return true;
  }

  /** The connection is gone. The message forgets what it held, a socket fails it. */
  fail(error: Error): void {
    if (this.chunked) return;
    const told = this.#told;
    this.#told = [];
    deferTick(() => {
      this.#take();
      for (const callback of told) callback?.(error);
    });
  }

  #take(): NonNullable<Told> {
    const told = this.#told;
    this.#pieces = [];
    this.#told = [];
    this.length = 0;
    return (error) => {
      for (const callback of told) callback?.(error);
    };
  }
}
