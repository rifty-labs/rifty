/**
 * `net.Socket` of a browser realm. It reaches a server of the project, or a host outside through the
 * page's fetch, and carries HTTP/1.1: a `ClientRequest` may take it for its exchange, else the bytes
 * the program writes are read as requests (`wire.ts`). Any other protocol refuses by name.
 */
import {
  type Buffer,
  Duplex,
  NotImplementedError,
  addAbortSignal,
  deferTask,
  hasPortTable,
  isLoopbackHost,
  loadBuiltin,
  nodeNetwork,
  unpooledConcat,
  unpooledCopy,
  unpooledFromString,
} from '@riftydev/io';
import { bindFrame } from '@riftydev/io/internal';
import { wholeBody } from '@riftydev/io/internal/primitives';
import { AbortController } from '@riftydev/io/internal/web-classes';
import { checkBlockList } from '../address-classes.ts';
import { portHolder } from '../cross-realm/realm-life.ts';
import {
  type PortRegistration,
  kHttpServer,
  keptConnections,
  localServer,
  registrations,
  servedRequests,
} from '../port-registrations.ts';
import { kRequest } from './agent-connect.ts';
import { connResetException } from './client-connection.ts';
import { isHttpToken } from './client-headers.ts';
import {
  ClientSocket,
  closedByPeer,
  loopTask,
  peerEOF,
  responseTick,
  socketClosedBeforeConnectionError,
  socketClosedError,
  systemCause,
} from './client-socket.ts';
import { connRefusedError } from './client-upgrade.ts';
import { ConnectRefusal, type SocketPeer, connectRefusal } from './connect-options.ts';
import { bodyless, transportDecodedHeaders } from './decoded-headers.ts';
import {
  CROSS_REALM_PROBE_MS,
  exchangeWithPort,
  loopbackAddress,
  portAnswers,
  requestOf,
} from './exchange.ts';
import { METHODS, maxHeaderSize } from './methods.ts';
import { checkShouldUseProxy, parseProxyConfigFromEnv } from './proxy-config.ts';
import { fetchHttp, isRegistryOrigin } from './registry-route.ts';
import type { Wire, WireRequest } from './wire.ts';

type Options = Record<string, unknown>;
type Done = (error?: Error | null) => void;

interface Peer {
  readonly kind: SocketPeer;
  readonly tls: boolean;
  readonly url: URL;
  readonly port: number;
}

// net._normalizeArgs, then internal/tls/wrap.js normalizeConnectArgs.
// TLS spreads the caller's options over the positional host and port.
export function connectOptions(args: unknown[], tls: boolean): Options {
  const [first, second, third] = args;
  const base =
    first && typeof first === 'object'
      ? (first as Options)
      : typeof first === 'string' && !(Number(first) >= 0)
        ? { path: first }
        : { port: first, host: typeof second === 'string' ? second : undefined };
  if (!tls) return base;
  const options = second && typeof second === 'object' ? second : third;
  return { ...base, ...(options as Options) };
}

/** Whom the options name; what a browser cannot do for them refuses here, before anything opens. */
function peerOf(options: Options, tls: boolean): Peer {
  const name = tls ? 'tls.connect' : 'net.connect';
  const scheme = tls ? 'https:' : 'http:';
  if ((options.protocol && options.protocol !== scheme) || (!tls && options.secureEndpoint))
    throw new ConnectRefusal(name, 'a socket to this protocol is not one of this module');
  const { proxyEnv } = options;
  if (
    proxyEnv &&
    typeof proxyEnv === 'object' &&
    checkShouldUseProxy(parseProxyConfigFromEnv(proxyEnv as Options, scheme), options)
  )
    throw new ConnectRefusal(
      'http.Agent.proxyEnv',
      'the agent connects to its proxy; rifty has no socket to it',
    );
  const host = String(options.host || 'localhost');
  const port = Number(options.port);
  const authority = host.includes(':') ? `[${host}]` : host;
  const target = `${scheme}//${authority}:${port}`;
  const url = !/[\s\\/?#@[\]]/.test(host) && URL.canParse(target) ? new URL(target) : undefined;
  const kind = isLoopbackHost(host)
    ? 'loopback'
    : url && isRegistryOrigin(url.origin)
      ? 'registry'
      : 'outside';
  const checked =
    tls &&
    (loadBuiltin('process')?.env as Options | undefined)?.NODE_TLS_REJECT_UNAUTHORIZED === '0'
      ? { rejectUnauthorized: false, ...options }
      : options;
  const refusal = connectRefusal(
    checked,
    { host, port },
    tls,
    options,
    kRequest in options ? undefined : kind,
  );
  if (refusal) throw refusal;
  if (!url) throw new ConnectRefusal(name, `no host is named ${host}`);
  if (tls && kind === 'loopback')
    throw new ConnectRefusal('node:https.loopback', 'no in-browser TLS server');
  return { kind, tls, url, port };
}

/** Behind `'secureConnect'` Node knows; the browser checks the certificate with the first request. */
const UNCHECKED: PropertyDescriptor = {
  enumerable: true,
  configurable: true,
  get(): never {
    throw new NotImplementedError(
      'tls.TLSSocket.authorized',
      'the browser checks the certificate with the first request; read it once the answer came',
    );
  },
};

/** What the browser keeps of its TLS. */
const TLS_MEMBERS = {
  authorized: false,
  getPeerCertificate(): never {
    throw new NotImplementedError('tls.TLSSocket.getPeerCertificate');
  },
  getCipher(): never {
    throw new NotImplementedError('tls.TLSSocket.getCipher');
  },
};

export interface SocketOptions {
  readonly allowHalfOpen?: boolean;
  readonly highWaterMark?: number;
  readonly readable?: boolean;
  readonly writable?: boolean;
  readonly signal?: AbortSignal;
}

/** Of `net.Socket`'s options: an OS socket to take over, a buffer to read into. */
const NO_HANDLE = ['fd', 'handle', 'onread'];

export class Socket extends ClientSocket {
  #peer: Peer | undefined;
  /** The server of this realm it connected to: a `ClientRequest` goes to no other. */
  #server: PortRegistration | undefined;
  /** Who has the port where another process does. */
  #holder = 0;
  /** Its last request to that one. */
  #asked: Request | undefined;
  #sent = false;
  /** The stream reads, from before the connection. */
  #reads = false;
  #received = 0;
  #written = 0;
  #wire: Wire | undefined;
  #loading: Promise<Wire> | undefined;
  #refed = true;
  #held = false;
  #preAborted = false;
  #processEnd: AbortSignal | undefined;
  readonly #retire = (): void => void this.destroy();
  readonly #loop = nodeNetwork()?.loop;
  /** Behind the TLS handshake, as a write from a `'connect'` listener. */
  #secured: (() => void) | undefined;
  declare secureConnecting?: boolean;

  constructor(options: SocketOptions = {}) {
    for (const key of NO_HANDLE)
      if ((options as Options | null)?.[key] != null)
        throw new NotImplementedError(`net.Socket.${key}`, 'there is no OS socket to adopt');
    const { blockList } = (options as Options | null) ?? {};
    if (blockList) {
      checkBlockList(blockList);
      throw new NotImplementedError('net.Socket.blockList', 'no address is known here to check');
    }
    const { allowHalfOpen = false, highWaterMark, readable, writable, signal } = options ?? {};
    super(undefined, { allowHalfOpen, highWaterMark, readable, writable });
    if (signal) this.#listen(signal);
  }

  #listen(signal: AbortSignal): void {
    this.#preAborted = signal.aborted;
    // An aborted one destroys at once.
    addAbortSignal(signal, this);
  }

  get pending(): boolean {
    return !this.#peer || this.connecting || this.destroyed;
  }

  get readyState(): string {
    if (this.connecting) return 'opening';
    if (this.readable) return this.writable ? 'open' : 'readOnly';
    return this.writable ? 'writeOnly' : 'closed';
  }

  /** Bytes of the program's own went in, or wait to. */
  get raw(): boolean {
    return this.#sent || this.writableLength > 0;
  }

  /** Of the program's own bytes; an exchange that took the socket counts none. */
  get bytesRead(): number | undefined {
    return this.used ? undefined : this.#received;
  }

  get bytesWritten(): number | undefined {
    return this.used ? undefined : this.#written + this.writableLength;
  }

  override answered(): void {
    if (this.#peer?.tls)
      Object.defineProperty(this, 'authorized', {
        value: true,
        writable: true,
        enumerable: true,
        configurable: true,
      });
  }

  override push(chunk: Uint8Array | null): boolean {
    if (chunk && !this.#received) this.answered();
    this.#received += chunk?.length ?? 0;
    return super.push(chunk);
  }

  address(): never {
    throw new NotImplementedError('net.Socket.address', 'the page tells no address');
  }

  resetAndDestroy(): this {
    return this.destroy(this.#peer ? undefined : socketClosedError());
  }

  /** Whether a `ClientRequest` may take it. */
  get free(): boolean {
    const { raw, used, writable } = this;
    return this.#peer?.kind === 'loopback' && !raw && !used && writable;
  }

  get outside(): boolean {
    return this.#peer !== undefined && this.#peer.kind !== 'loopback';
  }

  /** `net.Socket.connect`. A path has a socket of its own (`path-socket.ts`). */
  connect(...args: unknown[]): this {
    const options = connectOptions(args, false);
    if (options.path)
      throw new NotImplementedError(
        'net.Socket.connect.path',
        'net.connect(path) opens a path socket',
      );
    return this.#dial(peerOf(options, false), args.at(-1));
  }

  /** `net.connect` and `tls.connect`. */
  static open(options: Options, tls: boolean, listener: unknown): Socket {
    const peer = peerOf(options, tls);
    const { allowHalfOpen, highWaterMark, signal } = options as SocketOptions;
    const socket = new Socket({ allowHalfOpen, highWaterMark });
    if (options.timeout) socket.setTimeout(options.timeout);
    socket.#dial(peer, listener);
    if (signal) socket.#listen(signal);
    return socket;
  }

  #dial(peer: Peer, listener: unknown): this {
    if (this.#peer || this.destroyed)
      throw new NotImplementedError('net.Socket.connect', 'a socket connects once; open another');
    this.#peer = peer;
    this.connecting = true;
    if (peer.tls) {
      Object.defineProperties(this, Object.getOwnPropertyDescriptors(TLS_MEMBERS));
      this.secureConnecting = true;
    }
    if (typeof listener === 'function')
      this.once(peer.tls ? 'secureConnect' : 'connect', listener as never);
    this.#processEnd = this.#loop?.processEnd;
    this.#processEnd?.addEventListener('abort', this.#retire, { once: true });
    this.#hold();
    const { kind, port, url } = peer;
    this.#server = kind === 'loopback' ? localServer(port) : undefined;
    const connected = bindFrame((holder: number) => {
      if (this.destroyed) return;
      this.#holder = holder;
      if (kind === 'loopback') this.#server ??= localServer(port);
      if (!holder) this.destroy(connRefusedError(loopbackAddress(url.hostname), port));
      else if (this.#server && localServer(port) !== this.#server)
        this.destroy(connResetException('socket hang up'));
      else this.#connected();
    });
    if (kind !== 'loopback' || this.#server) loopTask(() => connected(1));
    else void portAnswers(port).then((holder) => loopTask(() => connected(holder)));
    return this;
  }

  #connected(): void {
    this.connecting = false;
    this.emit('connect');
    this.emit('ready');
    if (this.#reads) this._read();
    if (!this.secureConnecting) return;
    this.secureConnecting = false;
    if (!this.destroyed) {
      Object.defineProperty(this, 'authorized', UNCHECKED);
      this.emit('secureConnect');
    }
    if (this.#secured) responseTick(this.#secured);
    this.#secured = undefined;
  }

  /** Where the `ClientRequest` that took it goes. */
  route() {
    const { port, url } = this.#peer as Peer;
    if (!this.#server)
      return { kind: 'refused' as const, address: loopbackAddress(url.hostname), port };
    if (registrations.get(port) !== this.#server) return;
    return { kind: 'local' as const, port };
  }

  // Its request is on the loop from here on, and ends the socket.
  override onWritableEnd(end: () => void): void {
    super.onWritableEnd(end);
    Object.assign(this, { allowHalfOpen: true });
    this.#wire?.destroy();
    this.#hold();
  }

  #hold(): void {
    const holds = this.#refed && this.#peer !== undefined && !this.used && !this.destroyed;
    if (holds === this.#held) return;
    this.#held = holds;
    if (holds) this.#loop?.ref('TCPSocketWrap');
    else this.#loop?.unref('TCPSocketWrap');
  }

  ref(): this {
    this.#refed = true;
    this.#hold();
    return this;
  }

  unref(): this {
    this.#refed = false;
    this.#hold();
    return this;
  }

  // Inside there is no TCP: only Node's coercion of the delay shows.
  override setNoDelay(noDelay?: unknown): this {
    return this.outside ? super.setNoDelay(noDelay) : this;
  }

  override setKeepAlive(enable?: unknown, initialDelay?: unknown): this {
    if (this.outside) return super.setKeepAlive(enable);
    void ((initialDelay as number) / 1000);
    return this;
  }

  #refuseRaw(member: string): never {
    throw new ConnectRefusal(`net.Socket.${member}`, 'an HTTP exchange cannot carry raw bytes');
  }

  override read(size?: number): ReturnType<Duplex['read']> {
    if (!this.used) return Duplex.prototype.read.call(this, size);
    // Node has no buffered input before the connection opens.
    if (this.connecting) return null;
    // peerEOF calls read(0). Generated flow() also calls read() while draining the FIN.
    if (size !== 0 && !(size === undefined && this._readableState.flowing)) this.#refuseRaw('read');
    super.read(size);
    return null;
  }

  override write(...args: Parameters<Duplex['write']>): boolean {
    if (this.used) this.#refuseRaw('write');
    // `writeAfterFIN`
    if (this.readableEnded && this.writableEnded && !this.allowHalfOpen) {
      const ended = Object.assign(new Error('This socket has been ended by the other party'), {
        code: 'EPIPE',
      });
      const cb = args.slice(1).find((arg) => typeof arg === 'function') as Done | undefined;
      if (cb) responseTick(() => cb(ended));
      this.destroy(ended);
      return false;
    }
    return Reflect.apply(Duplex.prototype.write, this, args);
  }

  override end(...args: [chunk?: unknown, encoding?: unknown, cb?: unknown]): this {
    if (this.used) this.#refuseRaw('end');
    return Reflect.apply(
      Duplex.prototype.end as (...args: unknown[]) => unknown,
      this,
      args,
    ) as this;
  }

  /** Runs `run` once connected; `cb` hears of a socket closed before. */
  #whenConnected(run: () => void, cb: (error: Error) => void): void {
    const onConnect = (): void => {
      this.off('close', onClose);
      if (this.destroyed) cb(socketClosedError());
      else run();
    };
    const onClose = (): void => {
      this.off('connect', onConnect);
      cb(socketClosedBeforeConnectionError());
    };
    this.once('connect', onConnect);
    this.once('close', onClose);
  }

  override _write(chunk: Buffer, encoding: string, cb: (error?: Error) => void): void {
    if (chunk.length === 0 || !this.#peer) {
      cb(this.#peer ? undefined : socketClosedError());
      return;
    }
    this.#sent = true;
    // net.js _writeGeneric: Writable queues subsequent writes behind this one.
    // _construct would fail them all before the connection's close event.
    if (this.connecting) {
      this.#whenConnected(() => this._write(chunk, encoding, cb), cb);
      return;
    }
    // A write accepted on TCP readiness still waits for TLS readiness.
    if (this.secureConnecting) {
      this.#secured = () => {
        if (this.destroyed) cb(systemError('write', 'ECANCELED', -125));
        else this._write(chunk, encoding, cb);
      };
      return;
    }
    this.activity();
    const done = (error?: Error): void =>
      deferTask(() => {
        this.#written += chunk.length;
        cb(error);
      });
    const write = (wire: Wire): Promise<void> => wire.write(chunk).then(() => done());
    (this.#wire ? write(this.#wire) : this.#load().then(write)).catch(done);
  }

  /** What queued up behind a write goes as one, as Node's `writev`. */
  override _writev(parts: { chunk: unknown }[], cb: (error?: Error) => void): void {
    this._write(unpooledConcat(parts.map(({ chunk }) => chunk as Buffer)), 'buffer', cb);
  }

  override _read(): void {
    if (this.used) return;
    if (this.#wire) this.#wire.read();
    else if (this.pending) this.#reads = true;
    else if (!this.destroyed) this.#load().then((wire) => wire.read(), this.#fail);
  }

  readonly #fail = (error: Error): void => void this.destroy(error);

  override _final(cb: (error?: Error) => void): void {
    if (this.used) super._final(cb);
    else if (this.connecting) this.#whenConnected(() => this._final(cb), cb);
    else if (this.#wire) this.#wire.final(cb);
    // Without a handle there is no shutdown to wait for.
    else if (!this.#peer) cb();
    else
      deferTask(() => {
        cb();
        // Nothing was asked: the server's FIN answers this one.
        loopTask(() => !this.destroyed && peerEOF(this));
      });
  }

  override _destroy(error: Error | null, cb: (error: Error | null) => void): void {
    this.#processEnd?.removeEventListener('abort', this.#retire);
    this.#wire?.destroy();
    this.#hold();
    if (this.#peer) {
      super._destroy(error, cb);
      // Node 24.16 closes both the unconnected stream and the opening handle in this case.
      if (this.#preAborted) responseTick(() => this.emit('close'));
      return;
    }
    // Without a handle Node tells the close on the next tick.
    cb(error);
    responseTick(() => this.emit('close'));
  }

  override get retired(): boolean {
    return this.#processEnd?.aborted === true;
  }

  #load(): Promise<Wire> {
    this.#loading ??= import('./wire.ts').then(({ Wire }) => {
      const peer = this.#peer as Peer;
      const { kind, url } = peer;
      this.#wire = new Wire(
        {
          socket: this,
          kind,
          authority: url,
          send: (request) => this.#send(peer, request),
          lost: (error) => lost(kind, error),
          refusal: (feature) => refusal(peer, feature),
          activity: () => this.activity(),
          http:
            kind === 'registry' ||
            (this.#server ? kHttpServer in this.#server.handler : kind === 'outside' && !url.port),
          onServerClose: (closed) => {
            if (kind !== 'loopback') return () => {};
            return this.#server
              ? onKeptEnd(this.#server, closed)
              : onHolderGone(peer.port, this.#holder, closed);
          },
          served: () => this.#asked && servedRequests.get(this.#asked),
        },
        {
          AbortController,
          bytes: (text) => unpooledFromString(text, 'latin1'),
          concat: unpooledConcat,
          copy: unpooledCopy,
          isToken: isHttpToken,
          methods: METHODS,
          maxHeaderSize,
          systemError,
          bodyless,
          shownHeaders: transportDecodedHeaders,
          peerEOF,
          turn: deferTask,
          later: loopTask,
        },
      );
      if (this.destroyed || this.used) this.#wire.destroy();
      return this.#wire;
    });
    return this.#loading;
  }

  async #send({ kind, url, port }: Peer, request: WireRequest): Promise<Response> {
    const { method, path, signal } = request;
    const target = url.origin + path;
    const headers = request.headers as [string, string][];
    if (kind === 'loopback') {
      const asked = { ...request, url: target, headers };
      if (this.#server) {
        this.#asked = requestOf(asked);
        return this.#server.handler(this.#asked);
      }
      // Another process has the port by now: this connection went with the one before.
      if ((await portHolder(port, hasPortTable())) !== this.#holder)
        throw connResetException('socket hang up');
      return exchangeWithPort(port, loopbackAddress(url.hostname), asked);
    }
    const body = request.body && (await wholeBody(request.body, signal));
    return fetchHttp(target, { method, headers, body, signal }, 'socket');
  }
}

function onKeptEnd(server: PortRegistration, end: (all: boolean) => void): () => void {
  const kept = { server, end };
  keptConnections.add(kept);
  return () => void keptConnections.delete(kept);
}

/** A server of another process: nothing tells of its end, so a connection that waits asks. */
function onHolderGone(port: number, holder: number, closed: (gone: boolean) => void): () => void {
  const timer = setInterval(async () => {
    if ((await portHolder(port, hasPortTable())) !== holder) closed(true);
  }, CROSS_REALM_PROBE_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** The fields in Node's order: a `listen` error alone has `code` first. */
function systemError(syscall: string, code: string, errno: number): Error {
  return Object.assign(new Error(`${syscall} ${code}`), { errno, code, syscall });
}

/** The error the connection ended with; none where the server just closed it. */
function lost(kind: SocketPeer, error: unknown): Error | undefined {
  const { code, syscall } = Object(error) as NodeJS.ErrnoException;
  const closed =
    kind === 'loopback' ? code === 'ECONNRESET' && syscall === undefined : closedByPeer(error);
  return closed ? undefined : (systemCause(error) ?? (error as Error));
}

function refusal({ kind, tls }: Peer, feature: string): Error {
  if (kind === 'registry') return new NotImplementedError(`http.registry.socket.${feature}`);
  const name = tls ? 'tls.TLSSocket' : 'net.Socket';
  if (feature === 'read')
    return new NotImplementedError(
      `${name}.read`,
      'nothing was asked for 5 s: the program waits for a server that speaks first, and a browser socket carries HTTP/1.1 only',
    );
  return new NotImplementedError(
    feature === 'HTTP1.1' ? `${name}.write` : `${name}.write.${feature}`,
    'a browser socket carries HTTP/1.1 only, as the page fetch can send it',
  );
}
