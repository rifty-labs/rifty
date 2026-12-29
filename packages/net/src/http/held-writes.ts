import { type OwnSocketExchange, deferTick, getDefaultHighWaterMark } from '@riftydev/io';

export type Told = ((err?: Error) => void) | undefined;
/** `full`: `write()` had said to wait for `'drain'`. */
type Pass = (bytes: Uint8Array, told: Told, full?: boolean) => void;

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

/** Node's `useChunkedEncodingByDefault === false` methods: no body unless written. */
const BODYLESS_BY_DEFAULT = new Set(['GET', 'HEAD', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT']);

/** `_storeHeader`: whether a request with this head sends its body in chunks. */
export function sendsChunks(wire: [string, string][], method: string): boolean {
  const has = (what: string) => wire.some(([name]) => name.toLowerCase() === what);
  return has('transfer-encoding') || (!BODYLESS_BY_DEFAULT.has(method) && !has('content-length'));
}

/** `_storeHeader`: what it adds to a head that does not tell where its body ends. */
export function framing(
  wire: [string, string][],
  method: string,
  removed: ReadonlySet<string>,
  length: number | undefined,
): [string, string][] {
  const told = wire.some(([name]) => /^(content-length|transfer-encoding)$/i.test(name));
  if (told || BODYLESS_BY_DEFAULT.has(method)) return [];
  const trailer = wire.some(([name]) => /^trailer$/i.test(name));
  if (length !== undefined && !trailer && !removed.has('content-length'))
    return [['Content-Length', String(length)]];
  return removed.has('transfer-encoding') ? [] : [['Transfer-Encoding', 'chunked']];
}

/** Whether a request with this head has a body. */
export function hasBody(
  wire: readonly (readonly [string, string])[] | null,
  method: string,
): boolean {
  if (!BODYLESS_BY_DEFAULT.has(method)) return true;
  return (wire ?? []).some(
    ([name, value]) =>
      /^transfer-encoding$/i.test(name) || (/^content-length$/i.test(name) && Number(value) > 0),
  );
}

/**
 * What a request writes between `cork()` and `uncork()`: it leaves as one piece. Node's socket holds it, the
 * message itself what goes in chunks behind a head already written.
 */
export class HeldWrites {
  /** `kCorked`: below zero after an `uncork()` without its `cork()`, as in Node. */
  corked = 0;
  chunked = false;
  length = 0;
  #pieces: Uint8Array[] = [];
  #told: Told[] = [];
  /** So many, the first, the socket holds. */
  #inSocket = 0;

  get full(): boolean {
    return this.length >= getDefaultHighWaterMark(false);
  }

  /** What `write()` answers, `undefined` if it goes out now. */
  hold(bytes: Uint8Array, told: Told, headSent: boolean): boolean | undefined {
    const inMessage = this.chunked && (headSent || this.#pieces.length > 0);
    // The message holds on any count but zero.
    if (inMessage ? this.corked === 0 : this.corked <= 0) return undefined;
    if (!inMessage) this.#inSocket++;
    this.#add(bytes, told);
    return !this.full;
  }

  #add(bytes: Uint8Array, told: Told): void {
    this.#pieces.push(bytes);
    this.#told.push(told);
    this.length += bytes.byteLength;
  }

  /** `end(last)` uncorks: `last` leaves with what is held. `false`: nothing is. */
  end(pass: Pass, last: Uint8Array | undefined): boolean {
    this.corked = 0;
    if (last && this.#pieces.length) this.#add(last, undefined);
    return this.release(pass);
  }

  release(pass: Pass): boolean {
    const [pieces, told] = [this.#pieces, this.#told];
    if (!pieces.length) return false;
    const whole = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.byteLength, 0));
    let at = 0;
    for (const piece of pieces) {
      whole.set(piece, at);
      at += piece.byteLength;
    }
    const { full } = this;
    this.#pieces = [];
    this.#told = [];
    this.#inSocket = this.length = 0;
    const callAll = (error?: Error) => {
      for (const callback of told) callback?.(error);
    };
    pass(whole, callAll, full);
    return true;
  }

  /** The answer came and the socket closes: it lets out what it holds. */
  close(pass: Pass): void {
    if (!this.chunked) this.release(pass);
  }

  /** The connection is gone: the socket fails what it holds, the message forgets it. */
  fail(error: Error): void {
    const told = this.#told.splice(0, this.#inSocket);
    this.#pieces.splice(0, this.#inSocket);
    this.#inSocket = 0;
    deferTick(() => {
      if (!this.chunked) this.length = 0;
      for (const callback of told) callback?.(error);
    });
  }
}
