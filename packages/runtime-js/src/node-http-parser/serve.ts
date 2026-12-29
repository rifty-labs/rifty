/**
 * An `http.Server`'s connection that is bytes, a stream or a socket of the program's: Node's own
 * `_http_server` reads the requests off it and writes the answers.
 */
import type { HttpParserFile } from '@riftydev/io';
import type { ConsumedHandle, Rest } from './binding.ts';
import type { HttpParserDeps } from './load.ts';

interface Connection {
  readonly socket: { destroy(): void; readonly _httpMessage?: { readonly finished: boolean } };
}
type Server = Record<symbol, unknown>;
interface List {
  all(): Connection[];
  idle(): Connection[];
}

interface Socket {
  readonly _handle?: object | null;
  _unrefTimer?: () => void;
  readonly destroyed: boolean;
  activity(): void;
  tap?: (chunk: Uint8Array | null) => boolean;
  pass(chunk: Uint8Array | null): boolean;
  read(size: number): unknown;
  _read(): void;
  tellClose(failed: boolean): void;
  readonly pending: boolean;
  readonly connecting: boolean;
}

/** A `net.Socket` as Node's parser reads one: not its stream, but its handle, the bytes as they come. */
function readByHandle(socket: Socket, turn: (run: () => void) => void): void {
  const came: (Uint8Array | null)[] = [];
  /**
   * Of a chunk the parser began. Node reads it in one call, so nothing stops it: a pause, a listener
   * that takes the socket back, `destroy()`.
   */
  let rest: Rest | undefined;
  let reading = false;
  /** Its `'close'`, which takes the parser away: behind the chunk that `destroy()` came in. */
  let closed: (() => void) | undefined;
  let waits = false;
  /** What the stream said of its last chunk. */
  let flows = true;
  /** The connection was told to hold back. */
  let held = false;
  const handle: ConsumedHandle & Record<string, unknown> = {
    isStreamBase: true,
    reading: true,
    readStart() {
      handle.reading = true;
      go();
      return 0;
    },
    readStop() {
      handle.reading = false;
      return 0;
    },
  };
  const next = (): void => {
    waits = true;
    turn(() => {
      waits = false;
      go();
    });
  };
  const idle = (): boolean => !waits && !rest && came.length === 0;
  const go = (): void => {
    while (!waits && (rest || (!socket.destroyed && came.length > 0))) {
      if (!rest && handle.deliver && !handle.reading) return;
      const chunk = rest ? undefined : came.shift();
      const read = rest ?? (chunk && handle.deliver && (() => handle.deliver?.(chunk)));
      rest = undefined;
      if (read) {
        reading = true;
        try {
          rest = read();
        } finally {
          reading = false;
          if (!rest && closed) turn(closed);
          // What a listener throws stops nothing, where the program goes on.
          if (held || !idle()) next();
        }
      } else {
        flows = socket.pass(chunk ?? null);
        if (!chunk) socket.read(0);
      }
    }
    if (held && idle() && (!handle.deliver || handle.reading)) {
      held = false;
      if (handle.deliver || flows) socket._read();
    }
  };
  socket.tap = (chunk) => {
    came.push(chunk);
    go();
    held = !idle() || !(handle.deliver ? handle.reading : flows);
    return !held;
  };
  const { tellClose } = socket;
  socket.tellClose = (failed) => {
    closed = () => tellClose.call(socket, failed);
    if (!rest && !reading) closed();
  };
  Object.defineProperty(socket, '_handle', {
    get: () => (socket.destroyed ? null : handle),
    configurable: true,
  });
  socket._unrefTimer = () => socket.activity();
}

export function createServe(
  load: (id: string) => Record<string, unknown>,
  { deferPending }: HttpParserDeps,
): Pick<HttpParserFile, 'serve' | 'check' | 'end'> {
  const { checkConnections, connectionListener, kConnections, kServerResponse } = load(
    '_http_server',
  ) as {
    readonly checkConnections: () => void;
    readonly connectionListener: (socket: object) => void;
    readonly kConnections: symbol;
    readonly kServerResponse: symbol;
  };
  const { kIncomingMessage } = load('_http_common') as { kIncomingMessage: symbol };
  const { kUniqueHeaders } = load('_http_outgoing') as { kUniqueHeaders: symbol };
  const { ConnectionsList } = load('rifty/parser') as { ConnectionsList: new () => List };

  return {
    serve(given, socket, messages, listened) {
      const server = given as Server;
      server[kIncomingMessage] ??= messages.IncomingMessage;
      server[kServerResponse] ??= messages.ServerResponse;
      server[kUniqueHeaders] ??= messages.uniqueHeaders;
      // `setupConnectionsTracking`: without a port nothing is tracked.
      if (listened) server[kConnections] ??= new ConnectionsList();
      // rifty's `net.Socket`, whatever stands in its place in `net` now.
      if (typeof (socket as Partial<Socket>).pass === 'function') {
        const own = socket as unknown as Socket;
        // One without a connection has no handle; one that a server had before keeps its own.
        if (!own.tap && (own.connecting || !own.pending)) readByHandle(own, deferPending);
      }
      connectionListener.call(server, socket);
    },
    check(server) {
      if ((server as Server)[kConnections]) checkConnections.call(server);
    },
    /** `Server.prototype.closeAllConnections`, `closeIdleConnections` */
    end(server, all) {
      const list = (server as Server)[kConnections] as List | undefined;
      for (const { socket } of (all ? list?.all() : list?.idle()) ?? [])
        if (all || socket._httpMessage?.finished !== false) socket.destroy();
    },
  };
}
