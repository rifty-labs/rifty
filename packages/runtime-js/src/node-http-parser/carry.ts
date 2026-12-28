/**
 * A request over a socket of the program's own: Node's `_http_client` reads the answer, Node's
 * `OutgoingMessage` writes the request, both on rifty's `ClientRequest`.
 */
import type { CarriedCall, CarriedRequest, HttpParserFile, OwnSocketExchange } from '@riftydev/io';
import type { HttpParserDeps } from './load.ts';

type Run = (...args: unknown[]) => unknown;
interface Socket {
  readonly writable: boolean;
  readonly destroyed: boolean;
  _httpMessage: object | null;
  /** `ClientSocket.tick` of `@riftydev/net` */
  readonly tick?: (run: () => void) => void;
  on(event: string, listener: Run): void;
  write(data: unknown, encoding: unknown, callback: unknown): boolean;
}
interface Request {
  readonly method: string;
  readonly destroyed: boolean;
  socket: Socket | null;
  [member: string | symbol]: unknown;
}
interface Outgoing extends OwnSocketExchange {
  readonly finished: boolean;
  socket: Socket | null;
  outputData: { data: unknown; encoding: unknown; callback: unknown }[];
  outputSize: number;
  _implicitHeader(): void;
  _storeHeader(first: string, headers: unknown): void;
  _writeRaw(data: { length: number }, encoding: unknown, callback: unknown): boolean;
  _flushOutput(socket: Socket): boolean;
  _onPendingData(size: number): void;
  _finish(): void;
  _flush(): void;
  [member: string | symbol]: unknown;
}

/** `_http_client.js:330`: of these a body is told only when it is written. */
const BODYLESS = { __proto__: null, GET: 1, HEAD: 1, DELETE: 1, OPTIONS: 1, TRACE: 1, CONNECT: 1 };
const EVENTS = ['emit', 'on', 'once', 'removeListener', 'listenerCount'];
/** What Node's client reads of the request's options (`_http_client.js:262`–`:330`). */
const OPTIONS = ['insecureHTTPParser', 'maxHeaderSize', 'joinDuplicateHeaders'];
const REMOVED = {
  connection: '_removedConnection',
  'content-length': '_removedContLen',
  'transfer-encoding': '_removedTE',
};

export function createCarry(
  load: (id: string) => Record<string, unknown>,
  { nextTick, primordials }: HttpParserDeps,
): HttpParserFile['carry'] {
  const { ObjectDefineProperty, ReflectApply } = primordials as unknown as {
    ObjectDefineProperty: typeof Object.defineProperty;
    ReflectApply: typeof Reflect.apply;
  };
  const { onSocketNT, socketErrorListener, _deferToConnect } = load('_http_client') as Record<
    string,
    Run
  >;
  const { kNeedDrain } = load('internal/http') as { kNeedDrain: symbol };
  const { OutgoingMessage, kUniqueHeaders } = load('_http_outgoing') as {
    OutgoingMessage: new () => Outgoing;
    kUniqueHeaders: symbol;
  };

  return (carried: CarriedRequest, given: object, calls: readonly CarriedCall[]) => {
    const req = carried.request as Request;
    const socket = given as Socket;
    const out = new OutgoingMessage();
    for (const name of EVENTS)
      out[name] = (...args: unknown[]) => ReflectApply(req[name] as Run, req, args);
    req[kNeedDrain] ??= false;
    for (const name of ['destroyed', 'shouldKeepAlive', 'agent', kNeedDrain])
      ObjectDefineProperty(out, name, {
        get: () => req[name],
        set: (value) => {
          req[name] = value;
        },
      });
    // Set on the request; unset, not all are members of rifty's.
    const members: [string | symbol, unknown][] = [
      ['useChunkedEncodingByDefault', !(req.method in BODYLESS)],
      ['strictContentLength', false],
      ['_trailer', ''],
      [kUniqueHeaders, null],
    ];
    for (const [name, unset] of members)
      ObjectDefineProperty(out, name, { get: () => req[name] ?? unset });
    for (const name of OPTIONS)
      if (carried.options[name] !== undefined) req[name] = carried.options[name];
    out._implicitHeader = () => {
      const [first, headers, kept] = carried.head();
      if (out._header) return;
      const { shouldKeepAlive } = req;
      req.shouldKeepAlive = kept;
      const bare = carried.options.setDefaultHeaders === false;
      for (const [name, flag] of Object.entries(REMOVED))
        out[flag] = bare || carried.removed.has(name);
      out._storeHeader(first, headers);
      // The constructor rendered it, and then said a request without an agent keeps nothing.
      if (kept !== shouldKeepAlive) req.shouldKeepAlive = shouldKeepAlive;
    };
    // Upstream's, but for whose the socket is: the request's, not this message's.
    out._writeRaw = (data, encoding, callback) => {
      const conn = out.socket;
      if (conn?.destroyed) return false;
      if (conn?.writable && conn._httpMessage === req) {
        if (out.outputData.length > 0) out._flushOutput(conn);
        return conn.write(data, encoding, callback);
      }
      out.outputData.push({ data, encoding, callback });
      out.outputSize += data.length;
      return out.outputSize < (out.writableHighWaterMark as number);
    };
    // From the moment the request has its socket, its `'socket'` listeners too.
    for (const name of ['write', 'end', 'flushHeaders', '_flush']) {
      const call = out[name] as Run;
      out[name] = (...args: unknown[]) => {
        if (out.socket !== req.socket) out.socket = req.socket;
        const { finished } = out;
        const answer = ReflectApply(call, out, args);
        if (name === 'end') req.finished = out.finished;
        // `end()`'s own, for whose the socket is.
        if (
          name === 'end' &&
          !finished &&
          !out.outputData.length &&
          out.socket?._httpMessage === req
        )
          out._finish();
        return answer;
      };
    }
    out.flushTo = () => out._flush();
    out.defer = (method, args) => void ReflectApply(_deferToConnect as Run, req, [method, args]);
    // Destroyed before it had a socket: what it wrote goes nowhere.
    if (!req.destroyed)
      for (const [method, ...args] of calls) ReflectApply(out[method] as Run, out, args);
    // `ClientRequest.prototype.onSocket`
    socket._httpMessage = req;
    socket.on('error', socketErrorListener as Run);
    (socket.tick ?? nextTick)(() => (onSocketNT as Run)(req, socket));
    return out;
  };
}
