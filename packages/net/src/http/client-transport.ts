/** What `client.ts` hands a `ClientRequest`: the target and the transport of its exchange. */
import {
  NotImplementedError,
  normalizeEncoding,
  unknownEncodingError,
  unpooledCopy,
  unpooledFromString,
} from '@riftydev/io';
import type { AgentInstance as Agent } from './agent.ts';
import { invalidArgType } from './client-headers.ts';
import type { ClientRequest } from './client-request.ts';
import type { ClientSocket } from './client-socket.ts';

export interface OutgoingRequest {
  readonly socket: ClientSocket;
  readonly url: string;
  readonly method: string;
  readonly headers: readonly [string, string][];
  readonly body: ReadableStream<Uint8Array> | null;
  readonly signal: AbortSignal;
}

export type TransportResult =
  | { readonly response: Response; readonly headers?: Headers }
  | {
      readonly upgrade: {
        readonly cleanup: () => void;
        readonly socket: { destroy(err?: Error): void };
      };
    };

export type ClientTransport = (
  req: ClientRequest,
  out: OutgoingRequest,
) => Promise<TransportResult>;

export interface ClientRequestInit {
  readonly url: string;
  readonly method: unknown;
  readonly readEnv: (() => Record<string, string | undefined>) | undefined;
  readonly host: string;
  /** `options.path || '/'`, as Node keeps it (`req.path`). */
  readonly path: string;
  /** The path the URL carries: `path` in origin-form, else `/` and `path` is refused when sent. */
  readonly urlPath: string;
  readonly protocol: string;
  readonly headers: unknown;
  /** The `Host` value Node derives; `undefined` with `setHost: false`. */
  readonly hostHeader: string | undefined;
  readonly timeout: unknown;
  /** `user:password` for `Authorization: Basic` (Node `options.auth`). */
  readonly auth: unknown;
  readonly signal: unknown;
  /** The resolved agent (`client.ts` `resolveAgent`): it assigns the socket, and its options (Node `optsWithoutSignal`). */
  readonly agent: { readonly agent: Agent | undefined; readonly options: Record<string, unknown> };
}

/** Node's `write_` chunk check + string encoding. */
export function chunkBytes(chunk: unknown, encoding: unknown): Uint8Array {
  if (chunk === null) {
    throw Object.assign(new TypeError('May not write null values to stream'), {
      code: 'ERR_STREAM_NULL_VALUES',
    });
  }
  if (typeof chunk === 'string') {
    const enc = encoding === undefined || encoding === null ? 'utf8' : normalizeEncoding(encoding);
    if (enc === undefined) throw unknownEncodingError(encoding);
    // Node writes the string itself (`decodeStrings: false`): never the pool.
    return unpooledFromString(chunk, enc);
  }
  // The program may use its buffer again once the write is told done.
  if (chunk instanceof Uint8Array) return unpooledCopy(chunk);
  throw invalidArgType('chunk', 'of type string or an instance of Buffer or Uint8Array', chunk);
}

/** The scheme of the connection the agent created (`tls.connect` / `net.connect`), its port kept. */
export function connectionUrl(url: string, tls: boolean): string {
  const scheme = tls ? 'https:' : 'http:';
  if (!URL.canParse(url)) return url;
  const parsed = new URL(url);
  if (parsed.protocol === scheme) return url;
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  parsed.protocol = scheme;
  parsed.port = port;
  return parsed.href;
}

/** Where the request goes: `url`, or on its server the target Node would write for a rewritten `req.path`. */
export function requestUrl(url: string, tls: boolean, path: string, built: string): string {
  const connected = connectionUrl(url, tls);
  if (path === built) return connected;
  if (!path.startsWith('/'))
    throw new NotImplementedError(
      'http.request.path',
      "the request target is not a path (a proxy agent's absolute form); fetch sends only origin-form",
    );
  // The connected origin; an unparseable URL fails in the transport, as unrewritten.
  return URL.canParse(connected) ? new URL(connected).origin + path : connected;
}

/** The server's and the request's `Connection` header (Node's parser `shouldKeepAlive`). */
export function keepsAlive(
  method: string,
  wire: readonly [string, string][],
  response: Response,
): boolean {
  const close = (value: string | null | undefined): boolean =>
    value !== null && value !== undefined && /(?:^|,)\s*close\s*(?:,|$)/i.test(value);
  if (close(response.headers.get('connection'))) return false;
  // Nothing says where the body it stands for would end.
  const framed = ['content-length', 'transfer-encoding'].some((n) => response.headers.has(n));
  if (method === 'HEAD' && ![204, 304].includes(response.status) && !framed) return false;
  return !wire.some(([name, value]) => name.toLowerCase() === 'connection' && close(value));
}
