/**
 * What crosses between a client and a server of the project. A program's request and its answer go as
 * they are: a fetch `Request` rewrites the target, sorts the headers and refuses methods, `Response`
 * statuses.
 */
import { NotImplementedError } from '@riftydev/io';
import { Request, Response } from '@riftydev/io/internal/web-classes';
import type { PortHandler } from './port-registrations.ts';

export type HeaderPairs = Headers | readonly (readonly [string, string])[];

/** A fetch `Request` is one, without a `target`. */
export interface PortRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: HeaderPairs;
  readonly body: ReadableStream<Uint8Array> | null;
  /** The client's connection: its abort is the server's `'close'`. */
  readonly signal: AbortSignal;
  /** A program wrote this head: its target, and its headers with their case, order and repeats. */
  readonly target?: string | undefined;
  /** With `target`: takes each `1xx` ahead of the answer. */
  readonly interim?: ((head: PortHead) => void) | undefined;
}

export interface PortHead {
  readonly status: number;
  readonly statusText: string;
  readonly headers: HeaderPairs;
}

/** A fetch `Response` is one. */
export interface PortAnswer extends PortHead {
  readonly body: ReadableStream<Uint8Array> | null;
}

type Serve = (request: PortRequest) => Promise<PortAnswer> | PortAnswer;

/** On the handler of a program's server: it needs no `Request`. */
const kServe = Symbol('serve');

/** `serve` for whoever has a `Request`, too. */
export function portHandler(serve: Serve): PortHandler {
  const handler = async (request: Request) => responseOf(await serve(request));
  return Object.assign(handler, { [kServe]: serve });
}

export function askHandler(handler: PortHandler, request: PortRequest): ReturnType<Serve> {
  const serve = (handler as { [kServe]?: Serve })[kServe];
  return serve ? serve(request) : handler(requestOf(request));
}

function requestOf({ url, target, method, headers, body, signal }: PortRequest): Request {
  const init: RequestInit & { duplex: 'half' } = {
    method,
    headers: [...headers] as [string, string][],
    body,
    signal,
    duplex: 'half',
  };
  return new Request(target === undefined ? url : urlOf(url, target), init);
}

/** The URL fetch sends `target` by. Dots it resolves, and characters it percent-encodes, are its own. */
export function urlOf(url: string, target: string): string {
  if (!target.startsWith('/'))
    throw new NotImplementedError(
      'http.request.path',
      "the request target is not a path (a proxy agent's absolute form); fetch sends only origin-form",
    );
  // Cut off, and in the path turned into `/`: another address.
  if (/^[^?]*\\|#/.test(target))
    throw new NotImplementedError('http.request.path', `a browser would not ask for ${target}`);
  // One that is no URL fails in the transport.
  return URL.canParse(url) ? new URL(url).origin + target : url;
}

export function responseOf({ status, statusText, headers, body }: PortAnswer): Response {
  return new Response(body, { status, statusText, headers: [...headers] as [string, string][] });
}

/** As `Headers.get`, whatever the case of the names. */
export function headerIn(headers: HeaderPairs, name: string): string | null {
  const values: string[] = [];
  for (const [key, value] of headers) if (key.toLowerCase() === name) values.push(value);
  return values.length ? values.join(', ') : null;
}

/** `_http_client.js` `statusIsInformational`: another head follows. */
export const isInterim = (status: number): boolean => status < 200 && status !== 101;
