import {
  Buffer,
  Duplex,
  NotImplementedError,
  addAbortSignal,
  loadBuiltin,
  nodeNetworkLoop,
  unpooledConcat,
} from '@riftydev/io';
import {
  assertKeepAlive,
  assertNoDelay,
  handleCompletion,
  loopTask,
  peerEOF,
  responseTick,
  systemCause,
  timerDuration,
} from './client-socket.ts';
import { connectRefusal } from './connect-options.ts';
import { bodyless, transportDecodedHeaders } from './decoded-headers.ts';
import { isLoopbackHost } from './loopback.ts';
import { type RegistryRequest, RequestDecoder, unsupported } from './registry-request.ts';
import { fetchHttp, isRegistryOrigin } from './registry-route.ts';

type Options = Record<string, unknown>;

export function registryConnect(args: unknown[], tls: boolean) {
  const [first, second, third] = args;
  const opts =
    typeof first === 'object'
      ? (first as Options)
      : typeof second === 'string'
        ? { ...(typeof third === 'object' ? third : {}), host: second, port: first }
        : undefined;
  if (!opts) return;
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
  if (
    tls &&
    !('rejectUnauthorized' in opts) &&
    (loadBuiltin('process')?.env as Options | undefined)?.NODE_TLS_REJECT_UNAUTHORIZED === '0'
  )
    throw new NotImplementedError('node:https.rejectUnauthorized');
  const alpn = opts.ALPNProtocols;
  if (alpn != null && (!Array.isArray(alpn) || alpn.length !== 1 || alpn[0] !== 'http/1.1'))
    unsupported('ALPNProtocols');
  const highWaterMark = opts.highWaterMark;
  if (highWaterMark != null && (!Number.isSafeInteger(highWaterMark) || Number(highWaterMark) < 0))
    throw new TypeError('Invalid highWaterMark');
  const signal = opts.signal;
  if (signal != null && !(signal instanceof AbortSignal)) throw new TypeError('Invalid signal');
  // Applied by the Duplex or by the HTTP/1.1 framer. Validate all other options on the agent path.
  const checked = Object.create(opts, {
    ALPNProtocols: { value: undefined },
    highWaterMark: { value: undefined },
    signal: { value: undefined },
  });
  const err = connectRefusal(checked, { host, port }, tls);
  if (err) throw err;
  const socket = tls
    ? new SecureRegistrySocket(target, highWaterMark as number, signal)
    : new RegistrySocket(target, highWaterMark as number, signal);
  if (opts.timeout) socket.setTimeout(opts.timeout);
  const listener = args.at(-1);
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

export class RegistrySocket extends Duplex {
  readonly #target: URL;
  readonly #loop = nodeNetworkLoop();
  readonly #abort = new AbortController();
  readonly #preAborted: boolean;
  #decoder = new RequestDecoder();
  #busy = false;
  #closing = false;
  #held = false;
  #resume: (() => void) | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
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
    this.ref();
    // A pre-aborted signal can destroy synchronously. Install after private fields exist.
    if (signal) addAbortSignal(signal, this);
  }

  // Readiness means that the virtual HTTP transport is bound. Fetch connects on the first request.
  _construct(cb: (err?: Error) => void) {
    loopTask(() => {
      if (!this.destroyed) {
        this.connecting = false;
        this.emit('connect');
        this.emit('ready');
        if (this instanceof SecureRegistrySocket) {
          this.secureConnecting = false;
          this.emit('secureConnect');
        }
      }
      cb();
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
    this.#activity();
    return this;
  }
  #activity() {
    clearTimeout(this.#timer);
    if (this.timeout && !this.destroyed) {
      this.#timer = setTimeout(() => this.emit('timeout'), this.timeout);
      this.#timer.unref?.();
    }
  }

  override _write(chunk: Buffer, _encoding: string, cb: (error?: Error) => void) {
    try {
      this.#activity();
      if (this.#busy || this.#closing) unsupported('pipelining');
      const request = this.#decoder.write(chunk, this.#target.host);
      if (request) {
        this.#decoder = new RequestDecoder();
        this.#busy = true;
        void this.#send(request).catch((err) => this.destroy(systemCause(err) ?? err));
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

  async #send(req: RegistryRequest) {
    const { method, path, headers, body } = req;
    const response = await fetchHttp(
      this.#target.origin + path,
      { method, headers, body, signal: this.#abort.signal },
      'socket',
    );
    if (this.destroyed) {
      await response.body?.cancel();
      return;
    }
    const shown = transportDecodedHeaders(method, response) ?? response.headers;
    const connection = token(shown, 'connection');
    this.#closing = req.close || connection.includes('close');
    let head = `HTTP/1.1 ${response.status} ${response.statusText}\r\n`;
    for (const [key, value] of shown) {
      if (!hop.has(key) && !connection.includes(key)) head += `${key}: ${value}\r\n`;
    }
    const length = connection.includes('content-length') ? null : shown.get('content-length');
    const noBody = bodyless(method, response.status);
    const chunked = !noBody && response.body !== null && length === null;
    if (!noBody && !response.body && length === null) head += 'content-length: 0\r\n';
    if (chunked) head += 'transfer-encoding: chunked\r\n';
    head += this.#closing ? 'connection: close\r\n' : 'connection: keep-alive\r\n';
    const first = Buffer.from(`${head}\r\n`, 'latin1');
    if (noBody || !response.body || length === '0') {
      await response.body?.cancel();
      this.#finish(first);
      return;
    }
    await this.#push(first);
    const reader = response.body.getReader();
    let left = Number(length);
    try {
      while (!this.destroyed) {
        // Fetch cannot distinguish a reset from a truncated response. Leave
        // the frame incomplete and let the client's parser observe EOF.
        const part = await reader.read().catch(() => null);
        if (this.destroyed) return;
        if (!part) {
          this.#eof();
          return;
        }
        const { done, value } = part;
        if (done) {
          if (chunked) this.#finish(Buffer.from('0\r\n\r\n'));
          else this.#eof();
          return;
        }
        if (!value.length) continue;
        if (chunked) {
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
          if (left === 0) {
            const last = await reader.read().catch(() => null);
            if (!last) {
              this.#eof();
              return;
            }
            if (!last.done) unsupported('responseLength');
            this.#finish(value);
            return;
          }
          await this.#push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  #finish(bytes: Uint8Array) {
    // The parser may write its next request synchronously from the final push.
    if (this.destroyed) return;
    this.#busy = false;
    this.#activity();
    this.push(bytes);
    if (this.#closing || this.writableEnded) this.#eof();
  }
  #eof() {
    this.#closing = true;
    peerEOF(this);
  }

  override _final(cb: (err?: Error) => void) {
    if (this.#decoder.partial) {
      cb(new NotImplementedError('http.registry.socket.incomplete'));
      return;
    }
    if (!this.#busy) this.#eof();
    cb();
  }
  _destroy(err: Error | null, cb: (e: Error | null) => void) {
    this.connecting = false;
    this.unref();
    clearTimeout(this.#timer);
    this.#abort.abort();
    this.#resume?.();
    cb(err);
    // Node 24.16 closes both the unconnected stream and the opening handle in this case.
    if (this.#preAborted) responseTick(() => this.emit('close'));
    handleCompletion(() => responseTick(() => this.emit('close', !!err)));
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
