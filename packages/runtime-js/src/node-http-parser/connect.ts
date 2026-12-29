/**
 * `net.Socket.connect` of Node over a `_handle`, for a program that put its own `connect` in place of
 * the platform's (an interceptor of requests): it opens nothing until the handle is told to,
 * and whoever replaced the handle's `connect` answers in the server's place (ADR-0709).
 */
import type {
  HttpExchange,
  HttpExchangeAnswer,
  HttpExchangeRequest,
  HttpParserFile,
} from '@riftydev/io';
import type { HttpParserDeps } from './load.ts';

type Run = (...args: unknown[]) => unknown;
type Lookup = (host: string, options: object, callback: Run) => void;
interface Options extends Record<string, unknown> {
  readonly host?: unknown;
  readonly port?: unknown;
  readonly family?: unknown;
  readonly hints?: unknown;
  readonly localAddress?: unknown;
  readonly autoSelectFamily?: unknown;
  readonly lookup?: Lookup;
}
interface Address {
  address?: string;
  port?: number;
  family?: string;
}
interface Handle {
  readonly owner: Socket;
  closed: boolean;
  connect: Run;
  connect6: Run;
  close(callback?: Run): void;
  getpeername?(into: Address): number;
  getsockname?(into: Address): number;
  [member: string]: unknown;
}
interface Socket {
  connecting: boolean;
  sought?: Promise<void>;
  secureConnecting?: boolean;
  readonly destroyed: boolean;
  readonly retired: boolean;
  _handle: Handle | null;
  taken: boolean;
  unasked?: ((request: { onSocket(socket: object): void }, onError: Run) => void) | undefined;
  tick?: ((run: () => void) => void) | undefined;
  readonly errored: unknown;
  destroy(error?: unknown): void;
  end(callback?: Run): void;
  emit(event: string, ...args: unknown[]): boolean;
  on(event: string, listener: Run): void;
  off(event: string, listener: Run): void;
  once(event: string, listener: Run): void;
  ref(): void;
  unref(): void;
  _read(): void;
  activity(): void;
  _final(callback: Run): void;
  _destroy(error: unknown, callback: Run): void;
  [member: string | symbol]: unknown;
}

/** What a `TLSWrap` that met nobody answers. */
const UNMET: Record<string, unknown> = {
  getCertificate: undefined,
  getCipher: undefined,
  getEphemeralKeyInfo: { type: undefined, name: undefined, size: undefined },
  getFinished: undefined,
  getPeerCertificate: undefined,
  getPeerFinished: undefined,
  getPeerX509Certificate: undefined,
  getProtocol: 'TLSv1.3',
  getSession: undefined,
  getSharedSigalgs: [],
  getTLSTicket: undefined,
  getX509Certificate: undefined,
  isSessionReused: false,
};
const NO_TLS = [
  'enableTrace',
  'exportKeyingMaterial',
  'renegotiate',
  'setKeyCert',
  'setMaxSendFragment',
  'setServername',
  'setSession',
];

/** A socket for `fetch`, and what it failed with meanwhile. */
interface Taken {
  readonly socket?: Socket;
  readonly error?: unknown;
}

export function createConnect({
  asyncContext,
  Buffer,
  isIP,
  delegatesDns,
  isLoopbackHost,
  nextTick,
  NotImplementedError,
  loadBuiltin,
  runInFrame,
}: HttpParserDeps): Pick<HttpParserFile, 'connect' | 'over'> {
  /** What the platform's connection has; also asked through a socket that took its handle over. */
  const own = (socket: Socket, name: string): unknown =>
    Reflect.get(Object.getPrototypeOf(socket), name, socket);
  const addressOf = (socket: Socket, side: 'remote' | 'local') => (into: Address) => {
    const address = own(socket, `${side}Address`);
    if (address === undefined) return -107;
    Object.assign(into, {
      address,
      family: own(socket, `${side}Family`),
      port: own(socket, `${side}Port`),
    });
    return 0;
  };

  /** The virtual `TCP`, or `TLSWrap`, of a socket. */
  function handleOf(socket: Socket, dial: Run): Handle {
    let refed = true;
    const handle: Handle = {
      owner: socket,
      closed: false,
      connect: dial,
      connect6: dial,
      readStart: () => 0,
      readStop: () => 0,
      shutdown: () => 0,
      close(callback) {
        if (handle.closed) return;
        handle.closed = true;
        if (callback) nextTick(callback);
      },
      ref: () => {
        refed = true;
      },
      unref: () => {
        refed = false;
      },
      hasRef: () => refed,
      getpeername: addressOf(socket, 'remote'),
      getsockname: addressOf(socket, 'local'),
      // What Node triggers the next tick of the agent with; nothing here reads a trigger.
      getAsyncId: () => 0,
    };
    return handle;
  }

  const refused = (name: string): [string, Run] => [
    name,
    () => {
      throw new NotImplementedError(`tls.TLSSocket.${name}`);
    },
  ];

  /** `internal/tls/wrap.js`: what the interceptor calls of a `TLSWrap`, and hears of a `TLSSocket`. */
  function secure(socket: Socket, handle: Handle, options: Options): void {
    for (const [name, answer] of Object.entries(UNMET)) handle[name] = () => answer;
    Object.assign(handle, {
      start: () => 0,
      verifyError: () => undefined,
      getALPNNegotiatedProtocol: () => false,
      onhandshakedone: () => {
        if (!socket._handle) return;
        socket.alpnProtocol = (handle.getALPNNegotiatedProtocol as Run)();
        socket.servername = options.servername || false;
        socket.emit('secure');
      },
      onnewsession: (_id: unknown, session: unknown) => socket.emit('session', session),
    });
    Object.defineProperty(socket, Symbol('connect-options'), { value: options });
    const asks = Object.keys(UNMET).map((name): [string, Run] => [
      name,
      (...args) => {
        const to = socket._handle;
        const x509 = name.includes('X509');
        if (!to) return x509 ? undefined : null;
        const answer = (to[name] as Run)(...args);
        return answer || !name.endsWith('Certificate') || x509 ? answer : {};
      },
    ]);
    for (const [name, value] of Object.entries({
      authorized: false,
      authorizationError: null,
      alpnProtocol: null,
      disableRenegotiation: () => {},
      encrypted: true,
      servername: null,
      ...Object.fromEntries(asks),
      ...Object.fromEntries(NO_TLS.map(refused)),
    }))
      Object.defineProperty(socket, name, { configurable: true, writable: true, value });
    socket.on('secure', () => {
      if (!socket.secureConnecting) return;
      // `onConnectSecure`; rifty checks no certificate itself.
      const { checkServerIdentity: check, host, servername, rejectUnauthorized } = options;
      const name = servername || host || 'localhost';
      const ask = (method: string, ...args: unknown[]) => (socket[method] as Run)(...args);
      const checked = (check ?? refused('checkServerIdentity')[1]) as Run;
      let failed: unknown;
      try {
        failed = (handle.verifyError as Run)();
        if (!failed && !ask('isSessionReused'))
          failed = checked(name, ask('getPeerCertificate', true));
      } catch (error) {
        failed = error;
      }
      socket.authorized = !failed;
      if (failed) {
        const { code, message } = failed as { code?: unknown; message?: unknown };
        socket.authorizationError = code || message;
        if (rejectUnauthorized !== false) return void socket.destroy(failed);
      }
      socket.secureConnecting = false;
      socket.emit('secureConnect');
    });
  }

  /**
   * `net.js` `_getpeername` and `_getsockname`: of whoever has the handle; the peer's outlives it, its own
   * is asked once before the connection and once after.
   */
  function addresses(socket: Socket): void {
    let known: Address | undefined;
    let mine: Address | undefined;
    let early: unknown;
    const platform = socket._handle?.getsockname;
    const peer = (): Address => {
      const to = socket._handle;
      if (known || !to?.getpeername || socket.connecting) return known ?? {};
      const into: Address = {};
      if (!to.getpeername(into)) known = into;
      return into;
    };
    const local = (): Address => {
      const to = socket._handle;
      if (!to?.getsockname) return {};
      if (mine && early === socket.connecting) return mine;
      early = socket.connecting;
      mine = {};
      to.getsockname(mine);
      return mine;
    };
    const { address } = socket;
    for (const [side, ask] of Object.entries({ remote: peer, local }))
      for (const [name, key] of [
        ['Address', 'address'],
        ['Port', 'port'],
        ['Family', 'family'],
      ] as const)
        Object.defineProperty(socket, side + name, { configurable: true, get: () => ask()[key] });
    Object.defineProperty(socket, 'address', {
      configurable: true,
      writable: true,
      // The platform's refuses where the page tells none.
      value: () => {
        const to = socket._handle;
        return to && to.getsockname !== platform ? local() : (address as Run).call(socket);
      },
    });
  }

  const connect: HttpParserFile['connect'] = (given, asks, tls, peerOf, askLookup, dial) => {
    const socket = given as Socket;
    const options = asks as Options;
    const { family, lookup } = options;
    try {
      peerOf(options, !!tls);
    } catch (error) {
      // What only the platform cannot do is told once it is asked.
      if (!(error instanceof NotImplementedError)) throw error;
    }
    let dialled = false;
    const own: Run = (_req, address) => {
      if (dialled) return -114; // EALREADY
      dialled = true;
      // The browser tells nothing of its TLS; "no session yet" is so.
      if (tls)
        for (const name of Object.keys(UNMET))
          if (name !== 'getSession') [, handle[name]] = refused(name);
      try {
        // To a server of the project; a browser takes no address for a name outside.
        const asked = typeof lookup === 'function';
        const found = asked && isLoopbackHost(`${address}`);
        if (asked && !found && isLoopbackHost(String(options.host || 'localhost')))
          throw new NotImplementedError('net.connect.lookup', `${address} is not the project`);
        dial(peerOf(found ? { ...options, host: address, lookup: undefined } : options, !!tls));
      } catch (error) {
        socket.destroy(error);
      }
      return 0;
    };
    const handle = handleOf(socket, own);
    socket._handle = handle;
    const replaced = (): boolean =>
      socket._handle !== handle || handle.connect !== own || handle.connect6 !== own;
    const asked = (taken: boolean): void => {
      if (socket.unasked) socket.taken = taken;
      socket.unasked = undefined;
    };
    socket.taken = false;
    socket.unasked = (request, onError) => {
      socket._httpMessage = request;
      socket.on('error', onError);
      // Behind the handle's.
      nextTick(() => {
        socket.off('error', onError);
        // By now it was, or its program goes without.
        asked(true);
        let assign: (() => void) | undefined;
        socket.tick = (run) => {
          assign = run;
        };
        request.onSocket(socket);
        socket.tick = undefined;
        assign?.();
      });
    };
    socket.connecting = true;
    // Whoever takes the handle reads what the program wrote.
    (socket._writableState as { decodeStrings: boolean }).decodeStrings = false;
    addresses(socket);
    if (tls) secure(socket, handle, tls as Options);
    // Over a handle taken from another socket, that one's.
    const { _final, _destroy, ref, unref } = socket;
    let gone = false;
    Object.defineProperties(socket, {
      _final: {
        configurable: true,
        writable: true,
        value: (callback: Run) => {
          const owner = socket._handle?.owner;
          if (!owner || owner === socket) return _final.call(socket, callback);
          owner.end(callback);
        },
      },
      // Node hears the handle close: one that closed under another socket tells this one nothing.
      _destroy: {
        configurable: true,
        writable: true,
        value: (error: unknown, callback: Run) => {
          const last = socket._handle;
          gone = last?.closed === true;
          last?.close();
          _destroy.call(socket, error, callback);
          socket._handle = null;
          asked(true);
        },
      },
      retired: {
        configurable: true,
        get: () => gone || Reflect.get(Object.getPrototypeOf(socket), 'retired', socket),
      },
      ref: { configurable: true, value: () => hold(ref, 'ref') },
      unref: { configurable: true, value: () => hold(unref, 'unref') },
    });
    const hold = (own: () => void, name: 'ref' | 'unref'): Socket => {
      own.call(socket);
      const owner = socket._handle?.owner;
      if (owner && owner !== socket) owner[name]();
      else (socket._handle?.[name] as Run | undefined)?.();
      return socket;
    };

    const { port } = options;
    const host = String(options.host || 'localhost');
    const go = (address: string, version: number): void => {
      if (socket.destroyed || !socket.connecting) return;
      socket.emit('connectionAttempt', address, port, version);
      const to = socket._handle;
      if (!socket.connecting || !to) return;
      /** `ExceptionWithHostPort` of `internal/errors.js` */
      const failed = (errno: number, local?: string): unknown => {
        const { constants } = loadBuiltin('os') as {
          constants: { errno: Record<string, number> };
        };
        const known = Object.entries(constants.errno).find(([, value]) => value === -errno);
        const code = known?.[0] ?? `Unknown system error ${errno}`;
        const text = `connect ${code} ${address}:${port}${local ? ` - Local (${local})` : ''}`;
        return Object.assign(new Error(text), { errno, code, syscall: 'connect', address, port });
      };
      const req = {
        address,
        port,
        /** `net.js` `afterConnect` */
        oncomplete: (status: number): void => {
          if (socket.destroyed) return;
          socket.connecting = false;
          const { _writeGeneric: write } = socket;
          if (
            !dialled &&
            write === Object.getPrototypeOf(socket)._writeGeneric &&
            to.owner === socket
          )
            socket._writeGeneric = (...args: unknown[]) =>
              (args.at(-1) as Run)(new NotImplementedError('net.Socket._handle.writeBuffer'));
          if (status) return void socket.destroy(failed(status));
          socket.emit('connect');
          socket.emit('ready');
          if (tls && !dialled) (socket._handle?.start as Run | undefined)?.();
          socket._read();
        },
      };
      asked(replaced());
      const status = (version === 6 ? to.connect6 : to.connect)(req, address, Number(port));
      if (!status) return;
      const { localAddress, localPort } = socket;
      socket.destroy(failed(status as number, `${localAddress}:${localPort}`));
    };
    const version = isIP(host);
    if (version || typeof lookup !== 'function') {
      // The page resolves names.
      nextTick(() => {
        const own = !version && isLoopbackHost(host);
        const kind = version || (own && (family === 6 || family === 'IPv6') ? 6 : 4);
        const address = own ? (kind === 6 ? '::1' : '127.0.0.1') : host;
        if (own && socket.connecting) socket.emit('lookup', null, address, kind, host);
        go(address, kind);
      });
      return;
    }
    let delegated = false;
    let told = (): void => {};
    const asking = {
      get connecting() {
        return !delegated && socket.connecting;
      },
      emit: (...args: ['lookup', ...unknown[]]) => !delegated && socket.emit(...args),
    };
    const found = (address: string): void => {
      go(address, isIP(address));
      told();
    };
    const ask = askLookup(host, options as Record<string, unknown>, !isLoopbackHost(host));
    const run = (): void => ask(asking, found, (error) => socket.destroy(error));
    if (isLoopbackHost(host)) run();
    else delegated = delegatesDns(host, run);
    if (delegated) return void nextTick(() => go(host, 4));
    // Its request is heard of before the address, and goes out behind it.
    asked(true);
    if (dialled || socket.destroyed) return;
    socket.sought = new Promise((resolve) => {
      told = resolve;
    });
  };

  /** Undici's part of `fetch` over such sockets, in its caller's async context. */
  const over: HttpParserFile['over'] = (url, theirs) => {
    const frame = asyncContext.c;
    const inFrame = <T>(run: () => T): T => runInFrame(frame, run, undefined, []) as T;
    const ask = async ({ protocol, hostname, port }: URL): Promise<Taken | undefined> => {
      const tls = protocol === 'https:';
      if (!tls && protocol !== 'http:') return;
      const host = hostname.replace(/^\[|\]$/g, '');
      const secured = tls ? { servername: host, ALPNProtocols: ['http/1.1'] } : {};
      const options = { host, port: Number(port || (tls ? 443 : 80)), ...secured };
      let socket: Socket | undefined;
      try {
        socket = theirs(options, tls) as Socket | undefined;
      } catch (error) {
        return { error };
      }
      if (!socket) return;
      const tried = new Promise<unknown>((done) => {
        // It may fail before the request is there.
        for (const event of ['connect', 'error', 'close']) socket?.on(event, done);
      });
      await new Promise<unknown>((asked) => nextTick(asked));
      if (socket.taken || socket.unasked) return { socket };
      await tried;
      // The program closed it, or nobody answers there. What the platform cannot dial the browser may.
      if (socket.destroyed && !(socket.errored instanceof NotImplementedError)) return { socket };
      // The request goes over a connection of its own.
      socket.destroy();
      return;
    };
    let first: Promise<Taken | undefined> | undefined = ask(url);
    const taken = first.then((it) => !!it);
    const send = async (sent: HttpExchangeRequest, untaken: HttpExchange) => {
      // Each hop connects.
      const it = await (first ?? inFrame(() => ask(new URL(sent.url))));
      first = undefined;
      return it ? inFrame(() => exchange(it, sent, inFrame)) : untaken(sent);
    };
    return Object.assign(send, {
      taken,
      drop: () => void first?.then((it) => it?.socket?.destroy()),
    });
  };

  const exchange = (
    { socket, error = socket?.errored }: Taken,
    { url, method, headers, body, signal }: HttpExchangeRequest,
    inFrame: <T>(run: () => T) => T,
  ): Promise<HttpExchangeAnswer> =>
    new Promise((resolve, reject) => {
      if (signal.aborted) socket?.destroy();
      if (signal.aborted || error) return void reject(error ?? signal.reason);
      const target = new URL(url);
      const { request } = loadBuiltin(target.protocol.slice(0, -1)) as { request: Run };
      const req = request({
        protocol: target.protocol,
        host: target.hostname,
        port: target.port,
        path: target.pathname + target.search,
        method,
        headers: headers.flat(),
        createConnection: () => socket,
      }) as unknown as {
        on(event: string, listener: (value: never) => void): void;
        write(chunk: Uint8Array): boolean;
        once(event: string, listener: () => void): void;
        end(): void;
        destroy(error?: Error): void;
      };
      signal.addEventListener('abort', () => req.destroy(), { once: true });
      req.on('error', reject);
      req.on('response', (res: AsyncIterable<Uint8Array> & Record<string, unknown>) => {
        const raw = res.rawHeaders as string[];
        const pairs = new Headers();
        for (let i = 0; i < raw.length; i += 2)
          pairs.append(raw[i] as string, raw[i + 1] as string);
        const status = res.statusCode as number;
        const chunks = res[Symbol.asyncIterator]();
        const none = method === 'HEAD' || status === 204 || status === 205 || status === 304;
        if (none) (res.resume as Run).call(res);
        const answer: HttpExchangeAnswer = {
          status,
          statusText: res.statusMessage as string,
          headers: pairs,
          body: none
            ? null
            : new ReadableStream<Uint8Array<ArrayBuffer>>(
                {
                  pull: async (controller) => {
                    const { done, value } = await chunks.next();
                    if (done) controller.close();
                    else controller.enqueue(new Uint8Array(Buffer.from(value)));
                  },
                  cancel: () => req.destroy(),
                },
                { highWaterMark: 0 },
              ),
        };
        resolve(answer);
      });
      void (async () => {
        try {
          const reader = body?.getReader();
          for (;;) {
            const next = await reader?.read();
            if (!next || next.done) break;
            if (!inFrame(() => req.write(next.value)))
              await new Promise<void>((go) => req.once('drain', go));
          }
          inFrame(() => req.end());
        } catch (error) {
          req.destroy(error as Error);
        }
      })();
    });
  return { connect, over };
}
