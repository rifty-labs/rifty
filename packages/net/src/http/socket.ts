/**
 * `net.Socket` of a browser realm. Between two programs of the project it carries their bytes
 * (`pipe.ts`). To a server that answers requests, or a host outside through the page's fetch, it
 * carries HTTP/1.1: a `ClientRequest` may take it for its exchange, else the bytes the program writes
 * are read as requests (`wire.ts`). Any other protocol refuses by name.
 */
import {
  type Buffer,
  Duplex,
  NotImplementedError,
  addAbortSignal,
  bindReadsBytes,
  deferTask,
  hasPortTable,
  nodeNetwork,
  portBind,
  unpooledConcat,
} from '@riftydev/io';
import { asyncContext, bindFrame, isIPv4, runInFrame } from '@riftydev/io/internal';
import { wholeBody } from '@riftydev/io/internal/primitives';
import { checkBlockList } from '../address-classes.ts';
import { portHolder, realmIsHeld } from '../cross-realm/realm-life.ts';
import { type PathPeer, knockAtPath } from '../path-socket.ts';
import { PIPE_TOOLS, connectionName, knockForBytes, systemError } from '../pipe-tools.ts';
import type { Inflow, Pipe, PipeKnock, PipeLine } from '../pipe.ts';
import { type PortAnswer, type PortRequest, askHandler } from '../port-exchange.ts';
import {
  type ConnectionEnds,
  type PortRegistration,
  acceptOf,
  localServer,
  registrations,
  servedRequests,
} from '../port-registrations.ts';
import { takeClientPort } from '../registry.ts';
import { connResetException, type socketErrorListener } from './client-connection.ts';
import { invalidArgType, nodeError } from './client-headers.ts';
import {
  ClientSocket,
  kFamily,
  loopTask,
  peerEOF,
  responseTick,
  socketClosedBeforeConnectionError,
  socketClosedError,
} from './client-socket.ts';
import { connRefusedError } from './client-upgrade.ts';
import { ConnectRefusal } from './connect-options.ts';
import { askPort, portAnswers } from './exchange.ts';
import { openUpgrade } from './open-upgrade.ts';
import { httpParser } from './own-socket.ts';
import { fetchHttp } from './registry-route.ts';
import { type Peer, type Program, connectOptions, lost, peerOf, refusal } from './socket-peer.ts';
import { type Part, bytesOf, onServerClose, wireTools } from './wire-line.ts';
import type { Wire, WireRequest } from './wire.ts';

type Options = Record<string, unknown>;
type Done = (error?: Error | null) => void;

type PipeClass = typeof Pipe;

/** The two ends of a TCP connection, as this side has them. */
export interface SocketEnds {
  readonly local: ConnectionEnds;
  readonly remote: ConnectionEnds;
}

const connectError = (code: string, errno: number, address: string, port: number): Error =>
  Object.assign(new Error(`connect ${code} ${address}:${port}`), {
    errno,
    code,
    syscall: 'connect',
    address,
    port,
  });

const familyOf = (ends: ConnectionEnds | undefined): string | undefined =>
  ends && (ends.address.includes(':') ? 'IPv6' : 'IPv4');

/** What the browser keeps of its TLS; the certificate is checked with the first request. */
const TLS_MEMBERS = {
  get authorized(): never {
    throw new NotImplementedError('tls.TLSSocket.authorized');
  },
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
  #peer: Peer | Program | undefined;
  /** The server of this realm it connected to: a `ClientRequest` goes to no other. */
  #server: PortRegistration | undefined;
  /** Who has the port where another process does. */
  #holder = 0;
  /** Its last request to that one. */
  #asked: PortRequest | undefined;
  #sent = false;
  /** The stream asked for bytes. */
  #reads = false;
  #received = 0;
  /** Handed to the connection. */
  #written = 0;
  /** Of the last write that found it connecting. */
  #waiting = 0;
  #wire: Wire | undefined;
  #loading: Promise<Wire> | undefined;
  /** To a program that reads the bytes; until its server tells, to any of another process. */
  #pipe: Pipe | undefined;
  #ends: SocketEnds | undefined;
  /** Its peer's address, once asked for: that outlives the connection. */
  #remote: ConnectionEnds | undefined;
  #closed: (() => void) | undefined;
  #over = false;
  #refed = true;
  #held = false;
  #preAborted = false;
  #processEnd: AbortSignal | undefined;
  readonly #retire = (): void => void this.destroy();
  readonly #loop = nodeNetwork()?.loop;
  /** Behind the TLS handshake, as a write from a `'connect'` listener. */
  #secured: (() => void) | undefined;
  declare secureConnecting?: boolean;
  /** Node's, while the program's own `connect` stands in the platform's place (ADR-0709). */
  declare _handle?: { readonly owner: Socket } | null;
  /** Until that handle's `connect` is called: gives the socket to `request` on the tick after. */
  declare unasked?: (request: object, onError: typeof socketErrorListener) => void;
  /** The program answers on it, or reads its bytes. */
  taken = false;
  /** Opened by the platform for a request, whomever it goes to. */
  minted = false;
  /** Of `tls.connect`. */
  #tls: Options | undefined;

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
    return !(this.#peer || this._handle) || this.connecting || this.destroyed;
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

  get bufferSize(): number | undefined {
    return this.#peer && !this.destroyed ? this.writableLength : undefined;
  }

  get bytesWritten(): number | undefined {
    if (this.used) return undefined;
    const queued = (this as unknown as { writableBuffer: Part[] }).writableBuffer;
    return queued.reduce((n, part) => n + bytesOf(part).length, this.#written + this.#waiting);
  }

  override push(chunk: Uint8Array | null): boolean {
    this.#received += chunk?.length ?? 0;
    return super.push(chunk);
  }

  get #local(): ConnectionEnds | undefined {
    return this.destroyed ? undefined : this.#ends?.local;
  }

  get localAddress(): string | undefined {
    return this.#local?.address;
  }

  get localPort(): number | undefined {
    return this.#local?.port;
  }

  get localFamily(): string | undefined {
    return familyOf(this.#local);
  }

  get #peerName(): ConnectionEnds | undefined {
    if (!this.destroyed) this.#remote ??= this.#ends?.remote;
    return this.#remote;
  }

  get remoteAddress(): string | undefined {
    return this.#peerName?.address;
  }

  get remotePort(): number | undefined {
    return this.#peerName?.port;
  }

  get remoteFamily(): string | undefined {
    return familyOf(this.#peerName);
  }

  address(): object {
    if (this.outside)
      throw new NotImplementedError('net.Socket.address', 'the page tells no address');
    const local = this.#local;
    return local ? { address: local.address, family: this.localFamily, port: local.port } : {};
  }

  resetAndDestroy(): this {
    if (!(this.#peer || this._handle) || this.destroyed) return this.destroy(socketClosedError());
    if (this.#peer?.kind === 'program' && !this.#ends)
      throw nodeError(new TypeError('This handle type cannot be sent'), 'ERR_INVALID_HANDLE_TYPE');
    if (this.connecting && this.#readsBytes !== false)
      return this.once('connect', () => this.resetAndDestroy());
    if (this.#pipe) this.#pipe.resets = true;
    return this.destroy();
  }

  /** Whether a `ClientRequest` may take it. */
  get free(): boolean {
    const { minted, raw, taken, used, writable } = this;
    if (!(minted || this.#peer?.kind === 'loopback') || taken || raw || used || !writable)
      return false;
    return this.#pipe && !this.connecting ? false : !this.#readsBytes;
  }

  get outside(): boolean {
    return this.#peer?.kind === 'outside' || this.#peer?.kind === 'registry';
  }

  /** Whether its server reads bytes; without the table of ports only that one's answer tells. */
  get #readsBytes(): boolean | undefined {
    if (this.#peer?.kind !== 'loopback') return false;
    if (this.#server) return acceptOf(this.#server.handler) !== undefined;
    return hasPortTable() ? bindReadsBytes(this.#holder || portBind(this.#peer.port)) : undefined;
  }

  connect(...given: unknown[]): this {
    const args = Array.isArray(given[0]) ? given[0] : given;
    const options = connectOptions(args, false);
    const listener = args.at(-1);
    // Node asks `blockList` of the constructor alone; `open` has had it.
    if (!replaced() || options.path)
      return this.#dial(peerOf(options, false, 'blockList'), listener);
    if (typeof listener === 'function')
      this.once(this.#tls ? 'secureConnect' : 'connect', listener as never);
    httpParser().connect(this, options, this.#tls, peerOf, (peer) => this.#dial(peer as Peer));
    return this;
  }

  /** `net.connect` and `tls.connect`. */
  static open(options: Options, tls: boolean, listener: unknown): Socket {
    const peer = replaced() ? undefined : peerOf(options, tls);
    const { allowHalfOpen, highWaterMark, signal } = options as SocketOptions;
    if (signal && !('aborted' in Object(signal)))
      throw invalidArgType('signal', 'an instance of AbortSignal', signal);
    const socket = new Socket({ allowHalfOpen, highWaterMark });
    if (options.timeout) socket.setTimeout(options.timeout);
    // At a path: it has no address, so Node keeps the list and never asks it.
    if (options.blockList) Object.assign(socket, { blockList: options.blockList });
    if (peer) socket.#dial(peer, listener);
    else {
      if (tls) {
        socket.#tls = options;
        socket.secureConnecting = true;
      }
      socket.taken = true;
      // `net.js` `connect`: through whatever stands on the prototype.
      socket.connect([options, listener]);
    }
    if (signal) socket.#listen(signal);
    return socket;
  }

  /** A server's end of a connection (`net.ts`). */
  static accept(
    pipe: PipeClass,
    connection: string,
    realm: string,
    { allowHalfOpen, highWaterMark }: SocketOptions,
    ends: SocketEnds | undefined,
    inflow: Inflow | undefined,
    closed: () => void,
  ): Socket {
    // As Node's handle: in no async context, whoever resumes it.
    return runInFrame(
      null,
      () => {
        const socket = new Socket({ allowHalfOpen, highWaterMark });
        socket.#peer = { kind: 'program', tls: false };
        socket.#ends = ends;
        socket.#closed = closed;
        socket.#pipe = pipe.accept(socket.#line(connection), PIPE_TOOLS, realm, inflow);
        socket.#pipe.read();
        return socket;
      },
      undefined,
      [],
    ) as Socket;
  }

  /** The server's listener has had it. */
  static answer(socket: Socket): void {
    socket.#pipe?.answer();
  }

  #line(channel: string): PipeLine {
    return {
      socket: this,
      channel,
      tcp: this.#ends !== undefined,
      frame: asyncContext.c,
      refed: () => this.#refed,
      activity: () => this.activity(),
      retire: () => {
        this.#over = true;
        this.destroy();
      },
    };
  }

  /** Asks to be let in with bytes. */
  #knock(pipe: PipeClass, connection: string, knock: (lost: () => void) => PipeKnock): void {
    this.#pipe = pipe.dial(this.#line(connection), PIPE_TOOLS, knock, (error, http) => {
      if (http || this.used) this.#dropPipe();
      if (error) this.destroy(error);
      else this.#connected();
    });
    this.#hold();
  }

  #dropPipe(): void {
    this.#pipe?.destroy();
    this.#pipe = undefined;
    this.#hold();
  }

  #dialPath(path: PathPeer): this {
    if (path.id === undefined) loopTask(bindFrame(() => void this.destroy(path.error)));
    else
      import('../pipe.ts').then(
        bindFrame(({ Pipe }: { Pipe: PipeClass }) => {
          const connection = connectionName();
          this.#knock(Pipe, connection, (lost) => knockAtPath(path, connection, lost));
          // Node's connection is made by now: its server hears of it, and of its end.
          if (this.destroyed) this.#pipe?.destroy();
        }),
        this.#fail,
      );
    return this;
  }

  /** The connection's addresses; `false`: no port is left to connect from. */
  #place({ address, port }: Peer): boolean {
    const { port: local, leave } = takeClientPort();
    this.#ends = { local: { address, port: local }, remote: { address, port } };
    this.#closed = leave;
    return local !== 0;
  }

  #dial(peer: Peer | Program, listener?: unknown): this {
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
    this.carries();
    if (peer.kind === 'program') return this.#dialPath(peer.path as PathPeer);
    if (peer.kind === 'loopback') this.#dialPort(peer);
    else loopTask(bindFrame(() => void (this.destroyed || this.#connected())));
    return this;
  }

  /**
   * As Node's, it goes out at the next tick, to a name once that is looked up. It is to who listens at
   * that moment, whatever comes until this side hears: a destroyed one's server hears of it too.
   */
  #dialPort(peer: Peer): void {
    const { address, port, url } = peer;
    const literal = url.hostname.startsWith('[') || isIPv4(url.hostname);
    this.#server = localServer(port); // A `ClientRequest` asks for it at once.
    const connected = bindFrame((pipe?: PipeClass) => {
      const reset = connectError('ECONNRESET', -104, address, port);
      const bytes = pipe && !this.used && this.#readsBytes !== false;
      const same = this.#server
        ? localServer(port) === this.#server
        : !hasPortTable() || portBind(port) === this.#holder;
      if (!this.#server && !this.#holder) this.destroy(connRefusedError(address, port));
      else if (!same) this.destroy(reset);
      else if (this.destroyed && !bytes) return;
      else if (!this.#place(peer)) this.destroy(connectError('EADDRNOTAVAIL', -99, address, port));
      else {
        const { local } = this.#ends as SocketEnds;
        const connection = connectionName();
        const at = { port, server: this.#server, holder: this.#holder };
        // The table tells of a server in another process what the kernel does: it is there, busy or not.
        const early = !this.#server && hasPortTable() && realmIsHeld;
        if (bytes)
          this.#knock(pipe, connection, (lost) =>
            knockForBytes(at, connection, local, early, reset, lost),
          );
        if (this.destroyed) {
          this.#pipe?.destroy();
          this.#closed?.();
        } else if (early || !this.#pipe) this.#connected();
      }
    });
    let submitted = false;
    const submit = (): void => {
      submitted = !this.destroyed;
      this.#server = localServer(port);
      this.#holder = portBind(port);
    };
    const go = bindFrame(() => {
      if (!literal) submit();
      if (!submitted) return;
      const asks = !this.#server && !hasPortTable();
      if (!asks && this.#readsBytes === false) return void connected();
      Promise.all([import('../pipe.ts'), asks && portAnswers(port)]).then(
        ([{ Pipe }, holder]) =>
          loopTask(() => {
            if (asks) {
              this.#server = localServer(port);
              this.#holder = Number(holder);
            }
            connected(Pipe);
          }),
        this.#fail,
      );
    });
    if (literal) responseTick(submit);
    loopTask(go);
  }

  #connected(): void {
    this.connecting = false;
    this.#hold();
    this.activity();
    this.emit('connect');
    this.emit('ready');
    // `afterConnect`: read from the start, unless paused.
    if (this.#pipe && this._readableState.flowing !== false) this.#pipe.read();
    if (this.#reads) this._read();
    if (!this.secureConnecting) return;
    this.secureConnecting = false;
    if (!this.destroyed) {
      this.emit('secure');
      this.emit('secureConnect');
    }
    if (this.#secured) responseTick(this.#secured);
    this.#secured = undefined;
  }

  /** Where the `ClientRequest` that took it goes. */
  route() {
    const { address, port } = this.#peer as Peer;
    if (!this.#server) return { kind: 'refused' as const, address, port };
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

  /** As libuv's connect request: past `unref()` too. A pipe holds the process itself. */
  #hold(): void {
    const holds =
      (this.#refed || this.connecting) &&
      this.#peer !== undefined &&
      !this.#pipe &&
      !this.used &&
      !this.destroyed;
    if (holds === this.#held) return;
    this.#held = holds;
    const kind = this.#peer?.kind === 'program' ? 'PipeWrap' : 'TCPSocketWrap';
    if (holds) this.#loop?.ref(kind);
    else this.#loop?.unref(kind);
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
    // An interceptor hands over Node's defaults.
    return !this._handle && this.outside ? super.setNoDelay(noDelay) : this;
  }

  override setKeepAlive(enable?: unknown, initialDelay?: unknown): this {
    if (!this._handle && this.outside) return super.setKeepAlive(enable);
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

  override _write(chunk: Buffer | string, encoding: string, cb: (error?: Error) => void): void {
    this._writeGeneric(false, chunk, encoding, cb);
  }

  _unrefTimer(): void {
    this.activity();
  }

  /** `net.js`: where an interceptor takes the bytes; `data` are the parts of a `writev`. */
  _writeGeneric(
    writev: boolean,
    data: Buffer | string | Part[],
    encoding: string,
    cb: (error?: Error) => void,
  ): void {
    const chunk = Array.isArray(data)
      ? unpooledConcat(data.map(bytesOf))
      : bytesOf({ chunk: data, encoding });
    const owner = this._handle?.owner;
    if (owner && owner !== this) {
      this.#written += chunk.length;
      return void owner.write(chunk, cb as never);
    }
    if (!(this.connecting || (this.#peer && chunk.length))) {
      this.activity();
      cb(this.#peer ? undefined : socketClosedError());
      return;
    }
    if (chunk.length) this.#sent = true;
    const again = (): void => this._writeGeneric(writev, data, encoding, cb);
    // net.js _writeGeneric: Writable queues subsequent writes behind this one.
    // _construct would fail them all before the connection's close event.
    if (this.connecting) {
      this.#waiting = chunk.length;
      this.#whenConnected(again, cb);
      return;
    }
    // A write accepted on TCP readiness still waits for TLS readiness.
    if (this.secureConnecting) {
      this.#secured = () => {
        if (this.destroyed) cb(systemError('write', 'ECANCELED', -125));
        else again();
      };
      return;
    }
    this.activity();
    this.#waiting = 0;
    this.#written += chunk.length;
    if (this.#pipe) this.#pipe.write(chunk, cb);
    else this.#carry(chunk, cb);
  }

  /** As requests. */
  #carry(bytes: Buffer, cb: (error?: Error) => void): void {
    const done = (error?: Error): void => deferTask(() => cb(error));
    const write = (wire: Wire): Promise<void> => wire.write(bytes).then(() => done());
    (this.#wire ? write(this.#wire) : this.#load().then(write)).catch(done);
  }

  /** What queued up behind a write goes as one, as Node's `writev`. */
  override _writev(parts: Part[], cb: (error?: Error) => void): void {
    this._writeGeneric(true, parts, '', cb);
  }

  override _read(): void {
    if (this.used) return;
    this.#reads = true;
    if (this.#pipe) this.#pipe.read();
    else if (this.#wire) this.#wire.read();
    else if (this.#peer && !this.pending) this.#load().then((wire) => wire.read(), this.#fail);
  }

  readonly #fail = (error: Error): void => void this.destroy(error);

  override _final(cb: (error?: Error) => void): void {
    if (this.used) super._final(cb);
    else if (this.connecting) this.#whenConnected(() => this._final(cb), cb);
    else if (this.#pipe) this.#pipe.final(cb);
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
    this.#pipe?.destroy();
    this.#hold();
    if (this.#peer || this._handle) {
      super._destroy(error, cb);
      this.#closed?.();
      // Node 24.16 closes both the unconnected stream and the opening handle in this case.
      if (this.#preAborted) responseTick(() => this.emit('close'));
      return;
    }
    this.stopIdle();
    // Without a handle Node tells the close on the next tick, and not whether it failed.
    cb(error);
    responseTick(() => this.emit('close'));
  }

  override get retired(): boolean {
    return this.#over || this.#processEnd?.aborted === true;
  }

  protected override cancel(): boolean {
    return this.#pipe?.cancel() ?? false;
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
          upgrade: async (asked) => {
            const { address, port } = peer;
            if (kind === 'loopback') await this.#still(port);
            return openUpgrade(kind === 'loopback' ? port : undefined, { ...asked, address });
          },
          lost: (error) => lost(kind, error),
          refusal: (feature) => refusal(peer, feature),
          activity: () => this.activity(),
          http: kind !== 'outside' || !url.port,
          onServerClose: (closed) => {
            if (kind !== 'loopback') return () => {};
            return onServerClose(this.#server, peer.port, this.#holder, closed);
          },
          served: () => this.#asked && servedRequests.get(this.#asked),
        },
        wireTools(),
      );
      if (this.destroyed || this.used) this.#wire.destroy();
      return this.#wire;
    });
    return this.#loading;
  }

  /** Another server may have the port by now: this connection went with the one before. */
  async #still(port: number): Promise<void> {
    const same = this.#server
      ? localServer(port) === this.#server
      : (await portHolder(port, hasPortTable())) === this.#holder;
    if (!same) throw connResetException('socket hang up');
  }

  async #send({ address, kind, url, port }: Peer, request: WireRequest): Promise<PortAnswer> {
    const { method, path, signal } = request;
    if (kind === 'loopback') {
      const asked = {
        ...request,
        url: path.startsWith('/') ? url.origin + path : url.href,
        target: path,
      };
      if (this.#server) {
        this.#asked = asked;
        return askHandler(this.#server.handler, asked);
      }
      await this.#still(port);
      return askPort(port, address, asked, () => this.#refed);
    }
    const body = request.body && (await wholeBody(request.body, signal));
    const headers = request.headers as [string, string][];
    return fetchHttp(url.origin + path, { method, headers, body, signal }, 'socket');
  }
}

const { connect: ownConnect } = Socket.prototype;
/** The program put its own `connect` in place of the platform's. */
export const replaced = (): boolean => Socket.prototype.connect !== ownConnect;

/** For a request or `fetch`, while the program's own `connect` is in place. */
export function theirSocket(options: Options, tls: boolean, listener?: unknown) {
  if (!replaced()) return;
  const socket = Socket.open(options, tls, listener);
  socket.minted = true;
  socket[kFamily] = options.family;
  return socket;
}

/** Not the platform's exchange of one request: bytes go in and come out. */
export const carriesBytes = (socket: unknown): boolean =>
  socket instanceof ClientSocket
    ? socket instanceof Socket && !socket.used
    : typeof (socket as { write?: unknown } | null | undefined)?.write === 'function';
