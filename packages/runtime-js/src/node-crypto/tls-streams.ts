/**
 * The system's streams under Node's TLS, in the asset: `internalBinding`'s `tcp_wrap` and `pipe_wrap`
 * over rifty's own `net.Socket`, and the `_handle` of one a program gives to `new tls.TLSSocket`. Each
 * is a `JSStream` of the module: C++ reads and writes through it.
 */
import type { NodeCryptoDeps } from './load.ts';

type Req = Record<string, unknown> & {
  oncomplete(status: number, handle: object, req: object, readable: true, writable: true): void;
};
/** Node's `src/js_stream.cc`: C++ calls the `on…` members, `isClosing` too. */
interface JSStream {
  onread: () => void;
  readBuffer(bytes: Uint8Array): void;
  emitEOF(): void;
  finishWrite(req: object, status: number): void;
  finishShutdown(req: object, status: number): void;
}
interface NetSocket {
  readonly destroyed: boolean;
  readonly connecting: boolean;
  readonly pending: boolean;
  readonly remoteAddress?: string;
  readonly remotePort?: number;
  readonly remoteFamily?: string;
  readonly localAddress?: string;
  readonly localPort?: number;
  readonly localFamily?: string;
  tap?: (chunk: Uint8Array | null) => boolean;
  _read(): void;
  /** Its `connect`, whatever a program put there. */
  [connect: symbol]: (options: object) => void;
  _writev(parts: { chunk: Uint8Array }[], done: (error?: Error | null) => void): void;
  _final(done: () => void): void;
  destroy(error?: Error): void;
  resetAndDestroy(): void;
  ref(): void;
  unref(): void;
  setNoDelay(on: boolean): void;
  setKeepAlive(on: boolean, delay: number): void;
  on(event: string, listener: (...args: never[]) => void): NetSocket;
  once(event: string, listener: (...args: never[]) => void): NetSocket;
}
type SocketClass = (new () => NetSocket) & { readonly prototype: NetSocket };

export const UV: Readonly<Record<string, readonly [errno: number, message: string]>> = {
  ENOENT: [-2, 'no such file or directory'],
  EBADF: [-9, 'bad file descriptor'],
  EACCES: [-13, 'permission denied'],
  EINVAL: [-22, 'invalid argument'],
  EPIPE: [-32, 'broken pipe'],
  EPROTO: [-71, 'protocol error'],
  EADDRINUSE: [-98, 'address already in use'],
  ENETUNREACH: [-101, 'network is unreachable'],
  ECONNRESET: [-104, 'connection reset by peer'],
  ENOTCONN: [-107, 'socket is not connected'],
  ETIMEDOUT: [-110, 'connection timed out'],
  ECONNREFUSED: [-111, 'connection refused'],
  EHOSTUNREACH: [-113, 'host is unreachable'],
  ECANCELED: [-125, 'operation canceled'],
  EOF: [-4095, 'end of file'],
};
/** Node's `util.getSystemErrorName`, of these. */
export const getSystemErrorName = (errno: number): string | undefined =>
  Object.keys(UV).find((code) => UV[code]?.[0] === errno);
const errno = (code: string): number => (UV[code] ?? (UV.EPIPE as readonly [number, string]))[0];
const errnoOf = (error: Error): number => errno((error as { code?: string }).code ?? '');

export function createTlsStreams(
  NodeJSStream: new () => JSStream,
  Socket: SocketClass,
  owner: symbol,
  { schedule, gap, kConnect }: NodeCryptoDeps,
) {
  /** `raw`'s bytes, taken before its stream has them. */
  class SocketHandle extends NodeJSStream {
    reading = false;
    raw: NetSocket | undefined;
    /** What came while nobody read. */
    readonly #came: (Uint8Array | null)[] = [];
    #taken = false;
    #writes = false;
    #ends: object | undefined;
    #shut = false;

    constructor(raw?: NetSocket) {
      super();
      this.raw = raw;
      // What comes once TLS has left: nobody's.
      this.onread = () => {};
    }

    onreadstart(): number {
      const { raw } = this;
      this.reading = true;
      if (!this.#taken && raw) {
        this.#taken = true;
        raw.tap = (chunk) => {
          this.#came.push(chunk);
          this.#deliver();
          return this.reading;
        };
      }
      this.#deliver();
      if (this.reading) raw?._read();
      return 0;
    }

    onreadstop(): number {
      this.reading = false;
      return 0;
    }

    #deliver(): void {
      while (this.reading && this.#came.length > 0 && this.raw?.destroyed === false) {
        const chunk = this.#came.shift() as Uint8Array | null;
        if (chunk) this.readBuffer(chunk);
        else this.emitEOF();
      }
    }

    isClosing(): boolean {
      return this.raw?.destroyed ?? false;
    }

    // Past `raw`'s own stream: an error of theirs is the request's, and no event of `raw`.
    onwrite(req: object, parts: Uint8Array[]): number {
      const { raw } = this;
      if (!raw || raw.destroyed) return errno('EBADF');
      if (this.#shut) return errno('EPIPE');
      this.#writes = true;
      raw._writev(
        parts.map((chunk) => ({ chunk })),
        (error) =>
          // Not inside `onwrite`, as a write of the system's.
          schedule(() => {
            this.#writes = false;
            this.finishWrite(req, error ? errnoOf(error) : 0);
            // rifty's own refusal has no errno, and TLS tells no failure of a handshake's write.
            if (error && !('errno' in error)) raw.destroy(error);
            this.#shutdown();
          }),
      );
      return 0;
    }

    /** TLS asks while its last write is on the way, `close_notify` still to come (js_stream_socket.js). */
    onshutdown(req: object): number {
      this.#ends = req;
      this.#shutdown();
      return 0;
    }
    #shutdown(): void {
      const { raw } = this;
      const req = this.#ends;
      if (this.#writes || !req) return;
      this.#ends = undefined;
      this.#shut = true;
      const done = () => schedule(() => this.finishShutdown(req, 0));
      if (raw && !raw.destroyed) raw._final(done);
      else done();
    }

    #name(out: Record<string, unknown>, side: 'remote' | 'local'): number {
      const address = this.raw?.[`${side}Address`];
      if (address === undefined) return errno('ENOTCONN');
      out.address = address;
      out.port = this.raw?.[`${side}Port`];
      out.family = this.raw?.[`${side}Family`];
      return 0;
    }
    getpeername(out: Record<string, unknown>): number {
      return this.#name(out, 'remote');
    }
    getsockname(out: Record<string, unknown>): number {
      return this.#name(out, 'local');
    }

    close(done?: () => void): void {
      const { raw } = this;
      if (!raw || raw.destroyed) {
        if (done) schedule(done);
        return;
      }
      if (done) raw.once('close', done);
      raw.destroy();
    }
    reset(done?: () => void): number {
      if (done) this.raw?.once('close', done);
      this.raw?.resetAndDestroy();
      return 0;
    }
    ref(): void {
      this.raw?.ref();
    }
    unref(): void {
      this.raw?.unref();
    }
    setNoDelay(on: boolean): number {
      this.raw?.setNoDelay(on);
      return 0;
    }
    setKeepAlive(on: boolean, delay: number): number {
      this.raw?.setKeepAlive(on, delay * 1000);
      return 0;
    }
  }

  class Connecting extends SocketHandle {
    readonly #local: Record<string, unknown> = {};

    // Node names the kind of handle here.
    constructor(_kind: number) {
      super();
    }

    bind(localAddress: string, localPort: number): number {
      Object.assign(this.#local, { localAddress, localPort });
      return 0;
    }
    bind6(localAddress: string, localPort: number): number {
      return this.bind(localAddress, localPort);
    }

    dial(req: Req, options: object): number {
      const raw = new Socket();
      this.raw = raw;
      let connected = false;
      raw.once('connect', () => {
        connected = true;
        req.oncomplete(0, this, req, true, true);
      });
      const failed = (error: Error) =>
        (this as unknown as Record<symbol, { destroy(error: Error): void } | undefined>)[
          owner
        ]?.destroy(error);
      raw.on('error', (error: Error) => {
        if (connected) failed(error);
        else req.oncomplete(errnoOf(error), this, req, true, true);
      });
      try {
        raw[kConnect]?.({ ...options, ...this.#local, allowHalfOpen: true });
      } catch (error) {
        failed(error as Error); // An option refused by name.
      }
      return 0;
    }
  }

  class TCP extends Connecting {
    connect(req: Req, host: string, port: number): number {
      return this.dial(req, { host, port });
    }
    connect6(req: Req, host: string, port: number): number {
      return this.dial(req, { host, port });
    }
    open(): never {
      return gap('net.Socket.fd');
    }
  }
  class Pipe extends Connecting {
    connect(req: Req, path: string): number {
      return this.dial(req, { path });
    }
    open(): never {
      return gap('net.Socket.fd');
    }
  }

  /** A program's socket that Node's code meets gets the handle it asks for, if it has a connection. */
  const meet = (socket: NetSocket): void => {
    // `_unrefTimer` goes from a TLS socket to the one under it.
    Object.assign(socket, { _parent: null });
    if (Object.hasOwn(socket, '_handle') || (socket.pending && !socket.connecting)) return;
    const handle = new SocketHandle(socket);
    Object.defineProperty(socket, '_handle', {
      get: () => (socket.destroyed ? null : handle),
      configurable: true,
    });
  };

  const constants = { SOCKET: 0, SERVER: 1, IPC: 2, UV_TCP_IPV6ONLY: 1, UV_TCP_REUSEPORT: 2 };
  return {
    tcp_wrap: { TCP, TCPConnectWrap: class TCPConnectWrap {}, constants },
    pipe_wrap: { Pipe, PipeConnectWrap: class PipeConnectWrap {}, constants },
    meet,
  };
}
