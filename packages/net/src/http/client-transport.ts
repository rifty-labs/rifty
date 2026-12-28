/** What `client.ts` hands a `ClientRequest`: the target and the transport of its exchange. */
import {
  normalizeEncoding,
  unknownEncodingError,
  unpooledCopy,
  unpooledFromString,
} from '@riftydev/io';
import { type PortAnswer, type PortHead, headerIn } from '../port-exchange.ts';
import type { AgentInstance as Agent } from './agent.ts';
import { invalidArgType } from './client-headers.ts';
import type { ClientRequest } from './client-request.ts';
import type { ClientSocket } from './client-socket.ts';

export interface OutgoingRequest {
  readonly socket: ClientSocket;
  readonly url: string;
  readonly method: string;
  readonly target: string;
  readonly headers: readonly [string, string][];
  /** What Node adds to the head to tell where the body ends. */
  readonly framing: readonly [string, string][];
  readonly body: ReadableStream<Uint8Array> | null;
  readonly signal: AbortSignal;
  /** The program has begun to write the body, or ended without one. */
  readonly begun: () => boolean;
  /** A `1xx` came. */
  readonly interim: (head: PortHead) => void;
}

export type TransportResult = { readonly response: PortAnswer; readonly headers?: Headers };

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

/** Where `target` is asked for: the scheme of the connection the agent created (`tls.connect` / `net.connect`), its port kept. */
export function connectionUrl(url: string, tls: boolean, target: string): string {
  const scheme = tls ? 'https:' : 'http:';
  if (!URL.canParse(url)) return url;
  const parsed = new URL(url);
  if (parsed.protocol !== scheme) {
    const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
    parsed.protocol = scheme;
    parsed.port = port;
  }
  return target.startsWith('/') ? parsed.origin + target : parsed.href;
}

/** The server's and the request's `Connection` header (Node's parser `shouldKeepAlive`). */
export function keepsAlive(
  method: string,
  wire: readonly [string, string][],
  { status, headers }: PortHead,
): boolean {
  const close = (value: string | null | undefined): boolean =>
    value !== null && value !== undefined && /(?:^|,)\s*close\s*(?:,|$)/i.test(value);
  if (close(headerIn(headers, 'connection'))) return false;
  // Nothing says where the body it stands for would end.
  const framed = ['content-length', 'transfer-encoding'].some((n) => headerIn(headers, n) !== null);
  if (method === 'HEAD' && ![204, 304].includes(status) && !framed) return false;
  return !wire.some(([name, value]) => name.toLowerCase() === 'connection' && close(value));
}
