/**
 * `http-parser.wasm` of `@riftydev/runtime-js` as `@riftydev/net` asks it (ADR-0705): net cannot import runtime-js.
 */
import type { HttpExchangeOver } from './loopback.ts';

/** What Node's client takes from `node:http` of `@riftydev/net`. */
export interface HttpParserHost {
  /** Of the modules `node:http`'s messages stand on. */
  readonly require: (id: string) => unknown;
  readonly client: object;
  readonly maxHeaderSize: number;
  /** What `connect` stands on. */
  readonly delegatesDns: (host: string, run: () => void) => boolean;
  readonly isIP: (host: string) => number;
  readonly loadBuiltin: (name: string) => unknown;
}
/** A `ClientRequest` as its exchange over a socket of the program's own takes it. */
export interface CarriedRequest {
  readonly request: object;
  readonly options: Readonly<Record<string, unknown>>;
  /** Lowercase names of headers taken off it. */
  readonly removed: ReadonlySet<string>;
  /** The first line, the headers as given and `shouldKeepAlive` then: rendered now unless they are. */
  head(): readonly [first: string, headers: unknown, kept: boolean];
}
/** A call made before the socket came. */
export type CarriedCall = readonly [
  method: 'write' | 'end' | 'cork' | 'uncork' | 'flushHeaders' | '_implicitHeader' | 'defer',
  ...args: unknown[],
];
/** The writing half of that exchange, Node's `OutgoingMessage`. */
export interface OwnSocketExchange {
  readonly writableFinished: boolean;
  readonly writableCorked: number;
  readonly writableHighWaterMark: number;
  readonly writableLength: number;
  readonly writableNeedDrain: boolean;
  cork(): void;
  uncork(): void;
  write(...args: unknown[]): boolean;
  end(...args: unknown[]): unknown;
  flushHeaders(): void;
  _implicitHeader(): void;
  /** The request has its socket. */
  flushTo(): void;
  /** Calls the socket's `method` once it has connected. */
  defer(method: string, args: readonly unknown[]): void;
}
/** A program's own `lookup`, asked: `found` hears the address to connect to, on the tick after `failed` what is wrong. */
export type AskLookup = (
  socket: { readonly connecting: boolean; emit(event: 'lookup', ...args: unknown[]): boolean },
  found: (address: string) => void,
  failed: (error: Error) => void,
) => void;
/** Node's HTTP parser, the socket half of its client and its server's connection. */
export interface HttpParserFile {
  /** `require('_http_common')` */
  readonly common: Record<string, unknown>;
  /** `calls`: in order. */
  carry(carried: CarriedRequest, socket: object, calls: readonly CarriedCall[]): OwnSocketExchange;
  /**
   * `net.Socket.connect` while the program's own stands in its place: `dial` runs when nobody took the
   * handle's. `peerOf` throws Node's errors for the options, and what the platform cannot do for them;
   * `askLookup` is for a host that `options.lookup` finds.
   */
  connect<Peer>(
    socket: object,
    options: object,
    /** The options of `tls.connect`. */
    tls: object | undefined,
    peerOf: (options: Record<string, unknown>, tls: boolean) => Peer,
    askLookup: (host: string, options: Record<string, unknown>, any: boolean) => AskLookup,
    dial: (peer: Peer) => void,
  ): void;
  /** `fetch` over the sockets the program takes: `theirs` asks it. */
  over(
    url: URL,
    theirs: (options: Record<string, unknown>, tls: boolean) => object | undefined,
  ): HttpExchangeOver;
  /** An agent's pool of such sockets, `freeSockets[name]`: one its request left, one for the next. */
  keep(agent: object, socket: object, name: string, options: object, onError: () => void): void;
  take(agent: object, name: string): object | undefined;
  /** An `http.Server`'s connection that is bytes. `listened`: the server has had a port or a path. */
  serve(
    server: object,
    socket: object,
    messages: { IncomingMessage: object; ServerResponse: object; uniqueHeaders: object | null },
    listened: boolean,
  ): void;
  /** Such connections past the server's time limits are answered 408. */
  check(server: object): void;
  /** They end: `all`, or those between two requests. */
  end(server: object, all: boolean): void;
}
