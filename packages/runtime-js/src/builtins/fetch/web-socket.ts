/**
 * Inside `node-websocket.js` (ADR-0640): undici's `WebSocket`, Node's own, over net's connection to a
 * server of the project. The global stays the browser's class (`host-async-keepalive.ts`).
 */
import type { OwnRequest } from '@riftydev/io';
import type { bindFrame } from '@riftydev/io/internal';
import { AbortController } from '@riftydev/io/internal/web-classes';
import type { holdHostIo } from '../host-async-hold.ts';
import type { FetchCaller } from './dispatcher.ts';
import type { Dispatcher, FetchAlgorithm } from './generated/algorithm.js';
import type { UndiciBindings } from './generated/classes.js';

/** What the file takes from the bundle (`install.ts`), with the globals before the program's. */
export interface WebSocketHost {
  readonly bindings: UndiciBindings;
  readonly request: OwnRequest;
  readonly caller: () => FetchCaller;
  readonly hold: typeof holdHostIo;
  readonly bindFrame: typeof bindFrame;
  readonly dispatcher: () => Dispatcher | undefined;
}

type Upgrade = [
  response: { rawHeaders: string[] },
  socket: {
    unshift(chunk: Uint8Array): void;
    destroy(): void;
    removeAllListeners(): void;
    once(event: 'close', listener: () => void): void;
  },
  head: Uint8Array,
];

interface FetchingOptions {
  /** None: the default one. */
  readonly dispatcher?: Dispatcher;
  processResponse(response: object): void;
}

/** What the file's own copy of undici's fetch gives: a socket connects inside its constructor. */
interface Algorithm extends Pick<FetchAlgorithm, 'DispatchRequest' | 'errors'> {
  fetching(options: FetchingOptions): { abort(): void };
}

/** What undici's `connection.js` asks of its `fetch`, and its default dispatcher. */
export function webSocketTransport(host: WebSocketHost, algorithm: Algorithm) {
  const { bindings, request: ask } = host;
  /** What the class puts for no `dispatcher` of the program's. */
  const unnamed: Dispatcher = { dispatch: () => false };
  /** Of the connection failing now: Node's event says nothing of why. */
  let refusal: Error | undefined;

  function overNet({ owner, end }: FetchCaller, refuse: (error: Error) => void): Dispatcher {
    const dispatch: Dispatcher['dispatch'] = (options, handler) => {
      const request = new algorithm.DispatchRequest(options.origin, options, handler);
      const connection = new AbortController();
      const { signal } = connection;
      const release = host.hold(owner, 'TCPSocketWrap');
      const ended = (): void => connection.abort();
      end?.addEventListener('abort', ended, { once: true, signal });
      const fail = (error: unknown): void => {
        if (!request.aborted && !request.completed && !end?.aborted) request.onError(error);
        connection.abort();
        release();
      };
      request.onConnect((error) => fail(error ?? new algorithm.errors.RequestAbortedError()));
      const headers = ['host', new URL(options.origin).host, 'connection', 'upgrade', 'upgrade'];
      headers.push(request.upgrade as string, ...(request.headers as string[]));
      // Undici's client connects by itself: past a program's `http.request`, not past its `connect`.
      const req = ask(options.origin + request.path, {
        headers,
        agent: false,
        signal,
        timeout: 300_000, // undici's `headersTimeout`
      });
      req.on('timeout', () => fail(new algorithm.errors.HeadersTimeoutError()));
      req.on('error', (error) => {
        if ((error as Error).name === 'NotImplementedError') refuse(error as Error);
        fail(error);
      });
      req.on('response', () => fail(new algorithm.errors.SocketError('bad upgrade')));
      req.on('upgrade', (...args) => {
        const [{ rawHeaders }, socket, head] = args as Upgrade;
        if (head.length) socket.unshift(head);
        signal.addEventListener('abort', () => {
          // The program of a dead child hears no `close`.
          if (end?.aborted) socket.removeAllListeners();
          socket.destroy();
        });
        // A process that lives on does not keep the socket.
        socket.once('close', () => end?.removeEventListener('abort', ended));
        // A connection holds the realm; a child without one of its own is asked apart.
        if (owner) socket.once('close', release);
        else release();
        request.onUpgrade(
          101,
          rawHeaders.map((text) => (bindings[2] as typeof Buffer).from(text, 'latin1')),
          socket,
        );
      });
      req.end();
      return true;
    };
    return { dispatch };
  }

  return {
    getGlobalDispatcher: () => unnamed,
    failure: (reason: string): Error => refusal ?? new TypeError(reason),
    fetching(options: FetchingOptions): { abort(): void } {
      const caller = host.caller();
      let refused: Error | undefined;
      let { dispatcher = unnamed } = options;
      if (dispatcher === unnamed)
        dispatcher =
          host.dispatcher() ??
          overNet(caller, (error) => {
            refused = error;
          });
      return algorithm.fetching({
        ...options,
        dispatcher,
        // Undici comes to it by promises of its own, which keep no context here.
        processResponse: host.bindFrame((response: object) => {
          if (caller.end?.aborted) return;
          if (refused) (bindings[0]('node:process') as typeof process).emitWarning(refused);
          refusal = refused;
          options.processResponse(response);
          refusal = undefined;
        }),
      });
    },
  };
}
