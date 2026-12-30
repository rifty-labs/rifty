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
  /** With the path, as far as a URL can say it. */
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

/** What a handler gets: a request no program wrote stays fetch's. */
export const arriving = (request: PortRequest): PortRequest =>
  request.target === undefined ? requestOf(request) : request;

export function askHandler(handler: PortHandler, request: PortRequest): ReturnType<Serve> {
  const serve = (handler as { [kServe]?: Serve })[kServe];
  if (serve) return serve(request);
  if (request.target !== undefined) checkTarget(request.target);
  return handler(request instanceof Request ? request : requestOf(request));
}

/** Requests of this realm's own clients. */
const askedHere = new WeakSet<PortRequest>();
export const isAskedHere = (request: PortRequest): boolean => askedHere.has(request);

/** `askHandler` for a client of this realm. */
export function askHere(handler: PortHandler, request: PortRequest): ReturnType<Serve> {
  askedHere.add(request);
  return askHandler(handler, request);
}

function requestOf({ url, method, headers, body, signal }: PortRequest): Request {
  const init: RequestInit & { duplex: 'half' } = {
    method,
    headers: [...headers] as [string, string][],
    body,
    signal,
    duplex: 'half',
  };
  return new Request(url, init);
}

/** Refuses a target a browser would ask for as another one. Dots it resolves, and characters it percent-encodes, are its own. */
export function checkTarget(target: string): void {
  // `#` is cut off, `\\` in the path turned into `/`: another address.
  if (/^[^/]|^[^?]*\\|#/.test(target))
    throw new NotImplementedError('http.request.path', `a browser would not ask for ${target}`);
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
export const isInterim = (status: number): boolean =>
  status >= 100 && status < 200 && status !== 101;
