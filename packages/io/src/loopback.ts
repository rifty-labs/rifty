/**
 * A guest's loopback is the project's port registry (ADR-0180). net owns it and `node:http`'s
 * transport; Node's fetch (runtime-js, which cannot import net) sends through what net registers here.
 */
import { loopbackHost } from './loopback-host.ts';
import { bareHost, isIPv4, isIPv6 } from './util/ip-address.ts';

// Before a program replaces it.
const { URL } = globalThis;

/** Of a host as a program wrote it: IPv6 has many spellings, with brackets or without; IPv4 those of `inet_aton`. */
export function isLoopbackHost(hostname: string): boolean {
  const literal = hostname.replace(/^\[(.*)\]$/, '$1');
  // No URL has a zone.
  if (isIPv6(literal))
    return loopbackHost.test(new URL(`http://[${literal.split('%')[0]}]`).hostname);
  const host = bareHost(hostname);
  // Digits and dots that are no address are a name to ask a resolver for (`127.0.0.256`).
  return loopbackHost.test(host) && (isIPv4(host) || /[^\d.]/.test(host));
}

/**
 * `http:` or `https:` to this project's ports. A URL has written its host
 * out already: the service worker asks this alone, and carries no `isIPv6`.
 */
export function isLoopbackUrl(url: URL): boolean {
  return /^https?:$/.test(url.protocol) && loopbackHost.test(url.hostname);
}

export interface HttpExchangeRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: ReadableStream<Uint8Array> | null;
  /** The client's connection: its abort is the server's `'close'`. */
  readonly signal: AbortSignal;
}

export type HttpExchangeAnswer = Pick<Response, 'status' | 'statusText' | 'headers' | 'body'> & {
  /** Where the browser's own redirects ended. */
  readonly landed?: string;
};

/** A loopback request rejects with its socket's error: `ECONNREFUSED`, `ECONNRESET`. */
export type HttpExchange = (request: HttpExchangeRequest) => Promise<HttpExchangeAnswer>;

/** `http.request` of net, past what a program put in its place; answers as that does. */
export type OwnRequest = (
  url: string,
  options: { headers: string[]; agent: false; signal: AbortSignal; timeout: number },
) => {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  end(): unknown;
};

export let httpExchange: HttpExchange | undefined;
export let ownRequest: OwnRequest | undefined;
/** While a program's own `net.Socket.prototype.connect` is in place: over the sockets it takes, else by `untaken`. */
export interface HttpExchangeOver {
  (request: HttpExchangeRequest, untaken: HttpExchange): Promise<HttpExchangeAnswer>;
  /** It took the first one. */
  readonly taken: Promise<boolean>;
  /** Closes the first one if no request came for it. */
  drop(): void;
}
/** For a `fetch`. */
export let exchangeOver: ((url: URL) => HttpExchangeOver | undefined) | undefined;
export function registerHttpExchange(
  exchange: HttpExchange,
  over?: typeof exchangeOver,
  request?: OwnRequest,
): void {
  httpExchange = exchange;
  exchangeOver = over;
  ownRequest = request;
}

/**
 * `new WebSocket(...args)` to a loopback address: `native` is the browser's class, `newTarget` its heir.
 * The socket, and the prototype whose members are its own.
 */
export type LoopbackWebSocket = (
  native: typeof WebSocket,
  args: readonly unknown[],
  newTarget: typeof WebSocket,
) => [socket: object, members: object];

/** Node's `WebSocket` over net's connection (runtime-js `fetch/install.ts`), or who is missing for it. */
export let loopbackWebSocket: LoopbackWebSocket | undefined;
/** The first stays: an absence group comes before what it would leave without its half. */
export function registerLoopbackWebSocket(make: LoopbackWebSocket): void {
  loopbackWebSocket ??= make;
}

/** A socket's own `connect`, past what a program put in its place on `net.Socket.prototype`. */
export const kConnect = Symbol('connect');
