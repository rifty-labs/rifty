/**
 * `http.OutgoingMessage`, `http.ServerResponse`, `http.IncomingMessage`: Node v24.16.0's own text,
 * generated (`tools/publishing/generate-node-http.mjs`, ADR-0580 conveyor). rifty writes only the
 * bindings; what carries their bytes is the socket (`server-socket.ts`).
 */
import {
  Buffer,
  type EventEmitter as Emitter,
  EventEmitter,
  NotImplementedError,
  type Readable,
  Stream,
  getDefaultHighWaterMark,
  loadBuiltin,
  nodeInternals,
  primordials,
  rootStreamTick,
} from '@riftydev/io';
import { debuglog, isUint8Array, setTimeout } from '@riftydev/io/internal';
import createNodeHttp from './generated/node-http.js';

const hostSetTimeout = globalThis.setTimeout.bind(globalThis);

export type HeaderValue = string | number | readonly string[];
type Callback = (err?: Error | null) => void;
export type WriteHeadHeaders = Record<string, HeaderValue | undefined> | readonly unknown[];

/** A connection whose reply is a fetch `Response`: it has no trailers. */
export const refusesTrailers = Symbol('refusesTrailers');

/** What Node's messages call on the stream they are assigned. */
export interface MessageSocket extends Emitter {
  readonly [refusesTrailers]?: boolean;
  _httpMessage?: OutgoingMessage | null;
  readable: boolean;
  writable: boolean;
  destroyed: boolean;
  setTimeout(msecs: number, callback?: () => void): this;
  destroy(err?: Error): this;
}

export interface OutgoingMessage extends Emitter {
  writable: boolean;
  destroyed: boolean;
  finished: boolean;
  sendDate: boolean;
  shouldKeepAlive: boolean;
  chunkedEncoding: boolean;
  useChunkedEncodingByDefault: boolean;
  maxRequestsOnConnectionReached: boolean;
  strictContentLength: boolean;
  _last: boolean;
  _closed: boolean;
  _header: string | null;
  _headerSent: boolean;
  _hasBody: boolean;
  _keepAliveTimeout: number;
  _maxRequestsPerSocket?: number;
  readonly outputData: readonly unknown[];
  readonly errored: Error | null | undefined;
  readonly closed: boolean;
  readonly headersSent: boolean;
  readonly writableEnded: boolean;
  readonly writableFinished: boolean;
  readonly writableNeedDrain: boolean;
  readonly writableLength: number;
  readonly writableHighWaterMark: number;
  readonly writableCorked: number;
  socket: MessageSocket | null;
  connection: MessageSocket | null;
  setTimeout(msecs: number, callback?: (socket: never) => void): this;
  setHeader(name: string, value: HeaderValue): this;
  setHeaders(headers: Headers | ReadonlyMap<string, HeaderValue>): this;
  appendHeader(name: string, value: HeaderValue): this;
  getHeader(name: string): HeaderValue | undefined;
  getHeaderNames(): string[];
  getRawHeaderNames(): string[];
  getHeaders(): Record<string, HeaderValue | undefined>;
  hasHeader(name: string): boolean;
  removeHeader(name: string): void;
  flushHeaders(): void;
  addTrailers(headers: Record<string, string> | readonly (readonly [string, string])[]): void;
  write(chunk: string | Uint8Array, encoding?: string | null | Callback, cb?: Callback): boolean;
  end(
    chunk?: string | Uint8Array | null | Callback,
    encoding?: string | null | Callback,
    cb?: Callback,
  ): this;
  cork(): void;
  uncork(): void;
  destroy(error?: Error): this;
  _implicitHeader(): void;
}

export interface ServerResponse extends OutgoingMessage {
  readonly req: { readonly method?: string | null };
  statusCode: number;
  statusMessage: string | undefined;
  _expect_continue: boolean;
  assignSocket(socket: MessageSocket): void;
  detachSocket(socket: MessageSocket): void;
  writeHead(
    status: number,
    reason?: string | boolean | WriteHeadHeaders | null,
    headers?: WriteHeadHeaders | null,
  ): this;
  writeContinue(cb?: Callback): void;
  writeProcessing(cb?: Callback): void;
  writeEarlyHints(hints: Record<string, string | string[]>, cb?: Callback): void;
}

export interface IncomingMessage extends Readable {
  method: string;
  url: string;
  statusCode: number | null;
  statusMessage: string | null;
  headers: Record<string, string | string[] | undefined>;
  headersDistinct: Record<string, string[]>;
  rawHeaders: string[];
  trailers: Record<string, string>;
  trailersDistinct: Record<string, string[]>;
  rawTrailers: string[];
  httpVersion: string | null;
  httpVersionMajor: number | null;
  httpVersionMinor: number | null;
  joinDuplicateHeaders: boolean;
  complete: boolean;
  aborted: boolean;
  upgrade: boolean | null;
  socket: MessageSocket;
  connection: MessageSocket;
  client: MessageSocket;
  readonly signal: AbortSignal;
  readonly _readableState: Readable['_readableState'] & { resumeScheduled: boolean };
  _consuming: boolean;
  _dumped: boolean;
  setTimeout(msecs: number, callback?: () => void): this;
  _addHeaderLines(headers: string[], count: number): void;
  _addHeaderLine(
    this: { readonly joinDuplicateHeaders?: boolean },
    name: string,
    value: string,
    into: IncomingMessage['headers'],
  ): void;
  _dump(): void;
}

/** A constructor function: `new`, `.call(this, …)` and `util.inherits`. */
export interface NodeConstructor<Instance, Args extends unknown[]> {
  new (...args: Args): Instance;
  (this: Instance, ...args: Args): void;
  readonly prototype: Instance;
}
export interface MessageOptions {
  readonly highWaterMark?: number | undefined;
  readonly rejectNonStandardBodyWrites?: boolean | undefined;
}

const gap = (feature: string): never => {
  throw new NotImplementedError(feature);
};

/** The registry's channel once runtime-js registered it: this module evaluates before. */
export function lateChannel(name: string): {
  readonly hasSubscribers: boolean;
  publish(message: unknown): void;
} {
  let channel: { hasSubscribers: boolean; publish(message: unknown): void } | undefined;
  const live = () => {
    channel ??= (loadBuiltin('diagnostics_channel')?.channel as (n: string) => typeof channel)?.(
      name,
    );
    return channel;
  };
  return {
    get hasSubscribers() {
      return live()?.hasSubscribers ?? false;
    },
    publish: (message: unknown) => live()?.publish(message),
  };
}

/** `require(id)` of an id outside the generated set (the generator's `EXPECTED.bindings`). */
const bindings: Record<string, () => unknown> = {
  buffer: () => ({ Buffer }),
  diagnostics_channel: () => ({ channel: lateChannel }),
  events: () => EventEmitter,
  stream: () => Stream,
  'internal/abort_controller': () => ({ AbortController }),
  // No async ids: the tick runs as any other.
  'internal/async_hooks': () => ({
    symbols: { async_id_symbol: Symbol('async_id_symbol') },
    defaultTriggerAsyncIdScope: (
      _id: unknown,
      run: (...a: unknown[]) => unknown,
      ...a: unknown[]
    ) => run(...a),
  }),
  'internal/assert': () => nodeInternals('internal/assert'),
  'internal/errors': () => nodeInternals('internal/errors'),
  'internal/validators': () => nodeInternals('internal/validators'),
  'internal/constants': () => ({ CHAR_LOWERCASE_B: 98, CHAR_LOWERCASE_E: 101 }),
  // `PerformanceObserver` takes no `'http'` entries here.
  'internal/perf/observe': () => ({
    hasObserver: () => false,
    startPerf: () => gap('perf_hooks.PerformanceObserver.http'),
    stopPerf: () => gap('perf_hooks.PerformanceObserver.http'),
  }),
  'internal/streams/state': () => ({ getDefaultHighWaterMark }),
  // Resets the realm's `Date` header: the host's, no program's, whose end would leave the date standing.
  'internal/timers': () => ({
    setUnrefTimeout: (run: () => void, ms: number) => {
      (hostSetTimeout(run, ms) as { unref?: () => void }).unref?.();
    },
  }),
  'internal/util/debuglog': () => ({ debuglog }),
  'internal/util/types': () => ({ isUint8Array }),
  'internal/v8/startup_snapshot': () => ({ namespace: { isBuildingSnapshot: () => 0 } }),
};
const internalBindings: Record<string, () => unknown> = {
  // `--trace-event-categories` is not a rifty flag.
  trace_events: () => ({
    getCategoryEnabledBuffer: () => [0],
    trace: () => gap('trace_events.http'),
  }),
};

let load: ((id: string) => Record<string, unknown>) | undefined;
function create(): typeof load {
  const set = createNodeHttp(
    primordials,
    (binding) => (internalBindings[binding] ?? (() => gap(`internalBinding.${binding}`)))(),
    (module) => (bindings[module] ?? (() => gap(`http.require.${module}`)))(),
    { nextTick: rootStreamTick },
  );
  const { prototype } = set('_http_outgoing').OutgoingMessage as { prototype: OutgoingMessage };
  const { addTrailers } = prototype;
  prototype.addTrailers = function (headers) {
    if (this.socket?.[refusesTrailers])
      throw new NotImplementedError(
        'http.ServerResponse.addTrailers',
        'trailing headers are unmodelable over the fetch/SW Response bridge',
      );
    addTrailers.call(this, headers);
  };
  Object.defineProperty(prototype.addTrailers, 'name', { value: 'addTrailers' });
  return set;
}
/** A module of the generated set, or one it stands on. */
export function nodeModule(id: string): unknown {
  load ??= create() as NonNullable<typeof load>;
  return bindings[id]?.() ?? load(id);
}
const node = <T>(id: string, name: string): T => (nodeModule(id) as Record<string, T>)[name] as T;

export const OutgoingMessage = /* @__PURE__ */ node<
  NodeConstructor<OutgoingMessage, [options?: MessageOptions]>
>('_http_outgoing', 'OutgoingMessage');
export const ServerResponse = /* @__PURE__ */ node<
  NodeConstructor<ServerResponse, [req: object, options?: MessageOptions]>
>('_http_server', 'ServerResponse');
/** The table `writeHead` reads: a program may add to it. */
export const STATUS_CODES = /* @__PURE__ */ node<Record<string, string>>(
  '_http_server',
  'STATUS_CODES',
);
export const IncomingMessage = /* @__PURE__ */ node<
  NodeConstructor<IncomingMessage, [socket: MessageSocket]>
>('_http_incoming', 'IncomingMessage');
export const validateHeaderName = /* @__PURE__ */ node<(name: string, label?: string) => void>(
  '_http_outgoing',
  'validateHeaderName',
);
export const validateHeaderValue = /* @__PURE__ */ node<(name: string, value: unknown) => void>(
  '_http_outgoing',
  'validateHeaderValue',
);
/** `res[kUniqueHeaders]`: the names the server's `uniqueHeaders` option joins with `; `. */
export const kUniqueHeaders = /* @__PURE__ */ node<symbol>('_http_outgoing', 'kUniqueHeaders');
export const parseUniqueHeadersOption = /* @__PURE__ */ node<
  (names: unknown) => { has(name: string): boolean } | null
>('_http_outgoing', 'parseUniqueHeadersOption');
export const kNeedDrain = /* @__PURE__ */ node<symbol>('internal/http', 'kNeedDrain');
