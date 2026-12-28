/**
 * A guest's loopback is the project's port registry (ADR-0180). net owns it and `node:http`'s
 * transport; Node's fetch (runtime-js, which cannot import net) sends through what net registers here.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '0.0.0.0', '::1', '[::1]']);

// Whole 127.0.0.0/8 block is loopback (Node connects any 127.x.y.z locally).
export function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (LOOPBACK_HOSTS.has(lower)) return true;
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice('::ffff:'.length);
    if (/^127(\.\d{1,3}){3}$/.test(mapped)) return true;
    const parts = mapped.split(':');
    if (parts.length === 2) {
      const hi = Number.parseInt(parts[0] ?? '', 16);
      const lo = Number.parseInt(parts[1] ?? '', 16);
      if (Number.isInteger(hi) && Number.isInteger(lo)) {
        const firstOctet = (hi >> 8) & 0xff;
        return firstOctet === 127;
      }
    }
  }
  return /^127(\.\d{1,3}){3}$/.test(lower);
}

/** `http:` to this project's ports. rifty serves no TLS, so `https:` is never one of them. */
export function isLoopbackUrl(url: URL): boolean {
  return url.protocol === 'http:' && isLoopbackHost(url.hostname);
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
