import {
  Buffer,
  Duplex,
  NotImplementedError,
  addAbortSignal,
  loadBuiltin,
  nodeNetworkLoop,
  unpooledConcat,
} from '@riftydev/io';
import { asyncContext, bindFrame, runInFrame } from '@riftydev/io/internal';
import {
  assertKeepAlive,
  assertNoDelay,
  handleCompletion,
  loopTask,
  peerEOF,
  responseTick,
  socketClosedBeforeConnectionError,
  socketClosedError,
  systemCause,
  timerDuration,
} from './client-socket.ts';
import { connectRefusal } from './connect-options.ts';
import { bodyless, transportDecodedHeaders } from './decoded-headers.ts';
import { isLoopbackHost } from './loopback.ts';
import { type RegistryRequest, RequestDecoder, unsupported } from './registry-request.ts';
import { fetchHttp, isRegistryOrigin } from './registry-route.ts';

type Options = Record<string, unknown>;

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

export function registryConnect(opts: Options, tls: boolean, listener: unknown) {
  const host = opts.host;
  const port = Number(opts.port);
  if (
    typeof host !== 'string' ||
    !host ||
    /[\s\\/?#@]/.test(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    return;
  const scheme = tls ? 'https:' : 'http:';
  const name = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const url = `${scheme}//${name}:${port}`;
  if (!URL.canParse(url)) return;
  const target = new URL(url);
  if (!isRegistryOrigin(target.origin) || isLoopbackHost(target.hostname)) return;
  if (opts.protocol && opts.protocol !== scheme) unsupported('protocol');
  if (opts.proxyEnv) unsupported('proxyEnv');
  const checked =
    tls &&
    (loadBuiltin('process')?.env as Options | undefined)?.NODE_TLS_REJECT_UNAUTHORIZED === '0'
      ? { rejectUnauthorized: false, ...opts }
      : opts;
  const err = connectRefusal(checked, { host, port }, tls, 'registry');
  if (err) throw err;
  const Socket = tls ? SecureRegistrySocket : RegistrySocket;
  const socket = new Socket(target, opts.highWaterMark as number, opts.signal as AbortSignal);
  if (opts.timeout) socket.setTimeout(opts.timeout);
  if (typeof listener === 'function')
    socket.once(tls ? 'secureConnect' : 'connect', listener as never);
  return socket;
}

const hop = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'trailer',
  'upgrade',
  'set-cookie',
  'proxy-authenticate',
]);
const token = (headers: Headers, key: string) =>
  headers
    .get(key)
    ?.toLowerCase()
    .split(',')
    .map((t) => t.trim()) ?? [];

class Exchange {
  readonly controller = new AbortController();
  readonly request: RegistryRequest;
  constructor(request: RegistryRequest) {
    this.request = request;
  }

  frame(response: Response) {
    const { method } = this.request;
    const shown = transportDecodedHeaders(method, response) ?? response.headers;
    const connection = token(shown, 'connection');
    const close = this.request.close || connection.includes('close');
    let head = `HTTP/1.1 ${response.status} ${response.statusText}\r\n`;
    for (const [key, value] of shown) {
      if (key !== 'content-length' && !hop.has(key) && !connection.includes(key))
        head += `${key}: ${value}\r\n`;
    }
    const raw = connection.includes('content-length') ? null : shown.get('content-length');
    const length = raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
    const empty = bodyless(method, response.status) || !response.body || length === 0;
    // HTTP/1.1 parsers still need an explicit end for 205. HEAD and 304 may
    // describe the representation's length without transferring it.
    if (method !== 'HEAD' && response.status === 205) head += 'content-length: 0\r\n';
    else if (length !== null) head += `content-length: ${raw}\r\n`;
    else if (!empty) head += 'transfer-encoding: chunked\r\n';
    else if (!bodyless(method, response.status)) head += 'content-length: 0\r\n';
    head += close ? 'connection: close\r\n' : 'connection: keep-alive\r\n';
    return { first: Buffer.from(`${head}\r\n`, 'latin1'), close, empty, length };
  }
}

export class RegistrySocket extends Duplex {
  readonly #target: URL;
  readonly #loop = nodeNetworkLoop();
  readonly #processEnd = this.#loop?.processEnd;
  readonly #retire = () => this.destroy();
  #exchange?: Exchange;
  readonly #preAborted: boolean;
  #decoder = new RequestDecoder();
  #closing = false;
  #held = false;
  #pendingTlsWrite?: () => void;
  #resume: (() => void) | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #expire = (): void => {};
  readonly #frame = asyncContext.c;
  timeout = 0;
  connecting = true;

  constructor(target: URL, highWaterMark?: number, signal?: AbortSignal | null) {
    const options = {
      allowHalfOpen: false,
      emitClose: false,
      highWaterMark,
    };
    super(options);
    this.#target = target;
    this.#preAborted = signal?.aborted === true;
    this.#processEnd?.addEventListener('abort', this.#retire, { once: true });
    // A pre-aborted signal can destroy synchronously. Install after private fields exist.
    if (signal) addAbortSignal(signal, this);
    this.ref();
    // Virtual readiness. Fetch opens the network on dispatch.
    loopTask(() => {
      if (this.destroyed) return;
      this.connecting = false;
      this.emit('connect');
      this.emit('ready');
      if (!this.destroyed && this instanceof SecureRegistrySocket) {
        this.secureConnecting = false;
        this.emit('secureConnect');
      }
      if (this.#pendingTlsWrite) {
        responseTick(this.#pendingTlsWrite);
        this.#pendingTlsWrite = undefined;
      }
    });
  }

  ref() {
    if (!this.#held && !this.destroyed) {
      this.#held = true;
      this.#loop?.ref();
    }
    return this;
  }
  unref() {
    if (this.#held) {
      this.#held = false;
      this.#loop?.unref();
    }
    return this;
  }
  setNoDelay(value?: unknown) {
    assertNoDelay('socket.setNoDelay', value);
    return this;
  }
  setKeepAlive(value?: unknown, _delay?: unknown) {
    assertKeepAlive('socket.setKeepAlive', value);
    return this;
  }
  setTimeout(ms: unknown, cb?: () => void) {
    this.timeout = timerDuration(ms, 'msecs');
    if (cb) {
      if (this.timeout) this.once('timeout', cb);
      else this.removeListener('timeout', cb);
    }
    this.#expire = bindFrame(() => this.emit('timeout'));
    this.#activity();
    return this;
  }
  #activity() {
    clearTimeout(this.#timer);
    if (this.timeout && !this.destroyed) {
      this.#timer = setTimeout(this.#expire, this.timeout);
      this.#timer.unref?.();
    }
  }

  override _write(chunk: Buffer, _encoding: string, cb: (error?: Error) => void) {
    if (chunk.length === 0) return cb();
    // net.js _writeGeneric: Writable queues subsequent writes behind this one.
    // _construct would fail them all before the connection's close event.
    if (this.connecting) {
      const onConnect = () => {
        this.off('close', onClose);
        if (this.destroyed) cb(socketClosedError());
        else this._write(chunk, _encoding, cb);
      };
      const onClose = () => {
        this.off('connect', onConnect);
        cb(socketClosedBeforeConnectionError());
      };
      this.once('connect', onConnect);
      this.once('close', onClose);
      return;
    }
    // A write accepted on TCP readiness still waits for TLS readiness.
    if (this instanceof SecureRegistrySocket && this.secureConnecting) {
      this.#pendingTlsWrite = () => {
        if (this.destroyed)
          cb(Object.assign(new Error('write ECANCELED'), { code: 'ECANCELED', syscall: 'write' }));
        else this._write(chunk, _encoding, cb);
      };
      return;
    }
    try {
      this.#activity();
      if (this.#exchange || this.#closing) unsupported('pipelining');
      const request = this.#decoder.write(chunk, this.#target);
      if (request) {
        this.#decoder = new RequestDecoder();
        this.#exchange = new Exchange(request);
        void this.#send(this.#exchange).catch((err) => this.destroy(systemCause(err) ?? err));
      }
    } catch (error) {
      cb(error as Error);
      return;
    }
    cb();
  }

  override _read() {
    const resume = this.#resume;
    this.#resume = undefined;
    resume?.();
  }

  async #push(bytes: Uint8Array) {
    this.#activity();
    if (!this.push(bytes) && !this.destroyed)
      await new Promise<void>((resolve) => {
        this.#resume = resolve;
      });
  }

  async #send(exchange: Exchange) {
    const { method, path, headers, body } = exchange.request;
    const response = await fetchHttp(
      this.#target.origin + path,
      { method, headers, body, signal: exchange.controller.signal },
      'socket',
    );
    if (this.destroyed) {
      await response.body?.cancel();
      return;
    }
    const { first, close, empty, length } = exchange.frame(response);
    if (empty || !response.body) {
      await response.body?.cancel();
      this.#finish(first, close);
      return;
    }
    await this.#push(first);
    if (this.destroyed) return;
    const reader = response.body.getReader();
    let left = length;
    // Hold the final fixed-length bytes until Fetch confirms clean completion.
    let last: Uint8Array | undefined;
    try {
      while (!this.destroyed) {
        const part = await reader.read().catch(() => null);
        if (this.destroyed) return;
        if (!part || part.done) {
          if (part && left === null) this.#finish(Buffer.from('0\r\n\r\n'), close);
          else if (part && last) this.#finish(last, close);
          else this.#eof(); // Leave a truncated frame incomplete for the client parser.
          return;
        }
        const { value } = part;
        if (!value.length) continue;
        if (left === null) {
          await this.#push(
            unpooledConcat([
              Buffer.from(`${value.length.toString(16)}\r\n`),
              value,
              Buffer.from('\r\n'),
            ]),
          );
        } else {
          left -= value.length;
          if (left < 0) unsupported('responseLength');
          if (left === 0) last = value;
          else await this.#push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  #finish(bytes: Uint8Array, close: boolean) {
    if (this.destroyed) return;
    // A synchronous write or end from push belongs to the next exchange.
    const eof = close || this.writableEnded;
    this.#closing = eof;
    this.#exchange = undefined;
    this.#activity();
    this.push(bytes);
    if (eof && !this.destroyed) this.#eof();
  }
  #eof() {
    this.#closing = true;
    peerEOF(this);
  }

  override _final(cb: (err?: Error) => void) {
    if (this.connecting) {
      this.once('connect', () => this._final(cb));
      return;
    }
    if (this.#decoder.partial) {
      cb(new NotImplementedError('http.registry.socket.incomplete'));
      return;
    }
    if (!this.#exchange) this.#eof();
    cb();
  }
  _destroy(err: Error | null, cb: (e: Error | null) => void) {
    this.#processEnd?.removeEventListener('abort', this.#retire);
    this.connecting = false;
    this.unref();
    clearTimeout(this.#timer);
    this.#exchange?.controller.abort();
    this.#exchange = undefined;
    this.#resume?.();
    cb(err);
    // Process termination closes handles without delivering events to the next guest.
    if (this.#processEnd?.aborted) return;
    // Node 24.16 closes both the unconnected stream and the opening handle in this case.
    const close = (...args: boolean[]) => {
      if (!this.#processEnd?.aborted) this.emit('close', ...args);
    };
    if (this.#preAborted) responseTick(() => close());
    const closed = () => responseTick(() => close(!!err));
    runInFrame(this.#frame, handleCompletion, undefined, [closed]);
  }
}

class SecureRegistrySocket extends RegistrySocket {
  secureConnecting = true;
  get authorized(): never {
    throw new NotImplementedError('tls.TLSSocket.authorized');
  }
  getPeerCertificate(): never {
    throw new NotImplementedError('tls.TLSSocket.getPeerCertificate');
  }
  getCipher(): never {
    throw new NotImplementedError('tls.TLSSocket.getCipher');
  }
}
