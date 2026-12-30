/**
 * The bytes of a socket as HTTP/1.1 exchanges: what the program writes is read as requests, each one
 * goes the way of `node:http`'s, its answer comes back as bytes. Loaded with the first byte
 * (`socket.ts`), and imports nothing: a bundler that keeps one file (the isolate's) wraps in a call
 * all that an `import()` reaches.
 */
import type { Buffer, Duplex } from '@riftydev/io';
import { clearTimeout, setTimeout } from '@riftydev/io/internal';
import type { PortAnswer, PortHead } from '../port-exchange.ts';
import type { ServedRequest } from '../port-registrations.ts';
import type { SocketPeer } from './connect-options.ts';
import type { Handshake } from './open-upgrade.ts';

type Pair = readonly [name: string, value: string];

export interface WireRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: readonly Pair[];
  readonly body: ReadableStream<Uint8Array> | null;
  readonly signal: AbortSignal;
  readonly interim: (head: PortHead) => void;
}

/** The socket's side of it. */
export interface Line {
  readonly socket: Duplex;
  /** `registry`: the mapped npm registry, with rules of its own. */
  readonly kind: SocketPeer;
  /** Of the peer. */
  readonly authority: URL;
  readonly send: (request: WireRequest) => Promise<PortAnswer>;
  /** A WebSocket handshake; `open-upgrade.ts` tells what it answers. */
  readonly upgrade: (asked: Omit<Handshake, 'address'>) => Promise<PortAnswer | undefined>;
  /** The connection was lost: with its error, or as the server's FIN without one. */
  readonly lost: (error: unknown) => Error | undefined;
  readonly refusal: (feature: string) => Error;
  readonly activity: () => void;
  /** An HTTP server for all that is known: it will not speak first. */
  readonly http: boolean;
  /** The server ends its idle connections; `gone`: every one. */
  readonly onServerClose: (closed: (gone: boolean) => void) => () => void;
  /** The last request as an `http.Server` of this realm has it. */
  readonly served: () => ServedRequest | undefined;
}

export interface WireTools {
  /** The realm's, whatever the program puts on the global. */
  readonly AbortController: new () => AbortController;
  readonly systemError: (syscall: string, code: string, errno: number) => Error;
  readonly bytes: (text: string) => Buffer;
  readonly concat: (parts: Uint8Array[]) => Uint8Array;
  readonly copy: (part: Uint8Array) => Uint8Array;
  readonly isToken: (name: string) => boolean;
  readonly methods: readonly string[];
  readonly maxHeaderSize: number;
  readonly bodyless: (method: string, status: number) => boolean;
  /** Of an answer from outside. */
  readonly shownHeaders: (method: string, response: PortAnswer) => Headers | undefined;
  readonly headerIn: (headers: PortHead['headers'], name: string) => string | null;
  readonly peerEOF: (socket: Duplex) => void;
  /** A turn of its own: what a listener throws there is the program's uncaught exception. */
  readonly turn: (run: () => void) => void;
  /** A turn behind what the program does now, as what comes over a network. */
  readonly later: (run: () => void) => void;
}

/** The registry's: Chromium buffers an upload whole. */
const REGISTRY_UPLOAD = 16 * 1024 * 1024;
/** Of an upload its server has not read. */
const UPLOAD_ROOM = 64 * 1024;
/** Node's `headersTimeout`. */
const HEAD_MS = 60_000;
/** Silence after which a program that only listens is told: under the 10 s a client gives a server. */
const GREETING_MS = 5_000;

const END = Symbol('end');

interface Head {
  readonly method: string;
  readonly path: string;
  readonly headers: readonly Pair[];
  readonly close: boolean;
  readonly body: boolean;
  /** What follows it is no request. */
  readonly upgrade: boolean;
}

const tokens = (value: string): string[] =>
  value
    .toLowerCase()
    .split(',')
    .map((token) => token.trim());
/** The connection's own: the browser frames what it sends itself. */
const FRAMING = ['connection', 'content-length', 'keep-alive', 'transfer-encoding'];
const HOP = [...FRAMING, 'host', 'te'];

/** Origin-form requests, one after another. */
class Decoder {
  readonly #line: Line;
  readonly #tools: WireTools;
  #text = '';
  #target: { method: string; path: string } | undefined;
  readonly #fields: string[] = [];
  #headBytes = 0;
  #state: 'head' | 'size' | 'data' | 'delimiter' | 'end' | 'upgrade' = 'head';
  #left = 0;
  #chunked = false;
  #uploaded = 0;

  constructor(line: Line, tools: WireTools) {
    this.#line = line;
    this.#tools = tools;
  }

  /** In the middle of a request. */
  get partial(): boolean {
    return !(this.#state === 'head' || this.upgrade) || this.#headBytes > 0;
  }

  /** Behind a handshake: no request, unless its server serves that one as any other. */
  get upgrade(): boolean {
    return this.#state === 'upgrade';
  }

  plain(): void {
    this.#state = 'head';
  }

  /** In the middle of a request's head. */
  get inHead(): boolean {
    return this.#state === 'head' && this.#headBytes > 0;
  }

  *write(chunk: Buffer): Generator<Head | Uint8Array | typeof END, void, void> {
    for (let at = 0; at < chunk.length; ) {
      if (this.upgrade) throw this.#line.refusal('upgrade');
      if (this.#state === 'data') {
        // In pieces: the server takes one at a time.
        const part = chunk.subarray(at, at + Math.min(this.#left, UPLOAD_ROOM));
        at += part.length;
        this.#left -= part.length;
        if (this.#left === 0) this.#state = this.#chunked ? 'delimiter' : 'head';
        yield part;
        if (this.#state === 'head') yield END;
        continue;
      }
      const lf = chunk.indexOf(10, at);
      const until = lf < 0 ? chunk.length : lf + 1;
      this.#text += chunk.toString('latin1', at, until);
      if (this.#state === 'head') this.#headBytes += until - at;
      at = until;
      if (
        this.#headBytes > this.#tools.maxHeaderSize ||
        this.#text.length > this.#tools.maxHeaderSize
      )
        throw this.#line.refusal('headerSize');
      if (lf < 0) {
        // Another protocol is told at its first bytes: its line may never end.
        if (this.#state === 'head' && !this.#target && !this.#begins(this.#text))
          throw this.#line.refusal('HTTP1.1');
        return;
      }
      const line = this.#text.slice(0, -2);
      if (!this.#text.endsWith('\r\n'))
        throw this.#line.refusal(this.#target || this.#state !== 'head' ? 'CRLF' : 'HTTP1.1');
      this.#text = '';
      yield* this.#accept(line);
    }
  }

  /** Whether a request may still begin so; `PRI` and `CONNECT` are told once the line is there. */
  #begins(text: string): boolean {
    if (text === '\r') return true;
    const space = text.indexOf(' ');
    if (space < 0) return ['PRI', ...this.#tools.methods].some((name) => name.startsWith(text));
    return ['PRI', ...this.#tools.methods].includes(text.slice(0, space));
  }

  *#accept(line: string): Generator<Head | typeof END, void, void> {
    const { refusal, kind } = this.#line;
    if (this.#state === 'head') {
      if (!this.#target) {
        // Node's parser skips empty lines in front of a request.
        if (line) this.#target = this.#requestLine(line);
        else this.#headBytes = 0;
        return;
      }
      if (line) {
        this.#fields.push(line);
        return;
      }
      const head = this.#head(this.#target);
      this.#target = undefined;
      this.#headBytes = 0;
      this.#uploaded = 0;
      if (head.upgrade) this.#state = 'upgrade';
      yield head;
      if (!head.body) yield END;
      return;
    }
    if (this.#state === 'size') {
      const size = /^([\da-f]{1,13})[ \t]*(?:;.*)?$/i.exec(line)?.[1];
      if (!size) throw refusal('chunkSize');
      this.#left = Number.parseInt(size, 16);
      this.#state = this.#left ? 'data' : 'end';
      this.#uploaded += this.#left;
      if (kind === 'registry' && this.#uploaded > REGISTRY_UPLOAD) throw refusal('uploadSize');
      return;
    }
    if (line) throw refusal(this.#state === 'end' ? 'trailers' : 'CRLF');
    if (this.#state === 'delimiter') this.#state = 'size';
    else {
      this.#state = 'head';
      yield END;
    }
  }

  #requestLine(line: string): { method: string; path: string } {
    const { refusal } = this.#line;
    if (line.startsWith('CONNECT ')) throw refusal('CONNECT');
    if (line.startsWith('PRI ')) throw refusal('HTTP2');
    const [, method, path] = /^(\S+) ([!-~]+) HTTP\/1\.1$/.exec(line) ?? [];
    if (!method || !path || !this.#tools.methods.includes(method)) throw refusal('HTTP1.1');
    // A server of the project reads it itself.
    if (this.#line.kind === 'loopback') return { method, path };
    if (!path.startsWith('/') || /[#\\]/.test(path) || (this.#registry && path.startsWith('//')))
      throw refusal('target');
    // The browser's own form of it: a server would see another path.
    const target = this.#line.authority.origin + path;
    if (!URL.canParse(target) || new URL(target).href !== target) throw refusal('target');
    return { method, path };
  }

  get #registry(): boolean {
    return this.#line.kind === 'registry';
  }

  #head({ method, path }: { method: string; path: string }): Head {
    const { refusal, authority, kind } = this.#line;
    const headers = this.#fields.splice(0).map((field): Pair => {
      const colon = field.indexOf(':');
      const name = field.slice(0, Math.max(colon, 0));
      const value = field.slice(colon + 1).replace(/^[\t ]+|[\t ]+$/g, '');
      if (!this.#tools.isToken(name) || /[^\t\x20-\x7e\x80-\xff]/.test(value))
        throw refusal('headers');
      return [name, value];
    });
    const all = (name: string) =>
      headers.filter(([key]) => key.toLowerCase() === name).map(([, value]) => value);
    const own = kind === 'loopback';
    if (!own && !all('host').length) throw refusal('host');
    if (this.#registry) {
      const host = all('host').join().toLowerCase();
      const port = authority.port || (authority.protocol === 'https:' ? '443' : '80');
      if (host !== authority.host && host !== `${authority.hostname}:${port}`)
        throw refusal('host');
    }
    const connection = tokens(all('connection').join());
    const to = all('upgrade').join().toLowerCase();
    const upgrade = to !== '' && connection.includes('upgrade');
    // Half of it is a plain request, and the browser would drop that half.
    const half = !upgrade && (to !== '' || connection.includes('upgrade'));
    if (upgrade ? method !== 'GET' || to !== 'websocket' : half && !own) throw refusal('upgrade');
    if (!own && all('expect').length) throw refusal('expect');
    if (all('trailer').length) throw refusal('trailers');
    const [length = '0', ...more] = all('content-length');
    const [coding, ...codings] = all('transfer-encoding');
    if (
      !/^\d+$/.test(length) ||
      more.length ||
      (coding !== undefined && all('content-length').length)
    )
      throw refusal('content-length');
    if (codings.length || (coding !== undefined && coding.toLowerCase() !== 'chunked'))
      throw refusal('transfer-encoding');
    this.#chunked = coding !== undefined;
    this.#left = Number(length);
    if (this.#registry && this.#left > REGISTRY_UPLOAD) throw refusal('uploadSize');
    const body = this.#chunked || this.#left > 0;
    if (!own && body && (method === 'GET' || method === 'HEAD')) throw refusal('body');
    if (body) this.#state = this.#chunked ? 'size' : 'data';
    return {
      method,
      path,
      headers: own ? headers : headers.filter(([name]) => !FRAMING.includes(name.toLowerCase())),
      close: connection.includes('close'),
      body,
      upgrade,
    };
  }
}

class Exchange {
  readonly #abort: AbortController;
  readonly head: Head;
  readonly #left: () => void;
  #upload: ReadableStreamDefaultController<Uint8Array> | undefined;
  #room: (() => void) | undefined;
  /** Whether the server answers is known: what it did not take of the upload is dropped. */
  #known = false;

  /** `left`: the server's side of it is closed before it had the upload. */
  constructor(head: Head, abort: AbortController, left: () => void) {
    this.head = head;
    this.#abort = abort;
    this.#left = left;
  }

  get signal(): AbortSignal {
    return this.#abort.signal;
  }

  body(): ReadableStream<Uint8Array> | null {
    if (!this.head.body) return null;
    return new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.#upload = controller;
        },
        pull: () => this.#release(),
        // The server wants no more of it: the rest is read and dropped, once it is known to answer.
        cancel: () => {
          this.#upload = undefined;
          this.#left();
          if (this.#known) this.#release();
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: UPLOAD_ROOM }),
    );
  }

  /** What is left of the upload goes nowhere. */
  drop(): ReadableStreamDefaultController<Uint8Array> | undefined {
    const upload = this.#upload;
    this.#upload = undefined;
    this.#known = true;
    this.#release();
    return upload;
  }

  #release(): void {
    this.#room?.();
    this.#room = undefined;
  }

  answered(): void {
    this.#known = true;
    if (!this.#upload) this.#release();
  }

  get known(): boolean {
    return this.#known;
  }

  /** A write waits for the server to read. */
  get blocked(): boolean {
    return this.#room !== undefined;
  }

  async give(part: Uint8Array): Promise<void> {
    this.#upload?.enqueue(part);
    if (this.#upload ? (this.#upload.desiredSize ?? 1) <= 0 : !this.#known)
      await new Promise<void>((resolve) => {
        this.#room = resolve;
      });
  }

  uploaded(): void {
    this.drop()?.close();
  }

  abort(): void {
    this.#abort.abort();
    const reset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    this.drop()?.error(reset);
  }
}

/** What an open connection waits for with no answer on its way. */
type Due = 'fin' | 'head' | 'greeting' | 'next';

export class Wire {
  readonly #line: Line;
  readonly #tools: WireTools;
  readonly #decoder: Decoder;
  #unwatch: () => void;
  /** Its answer is not all with the program. */
  #exchange: Exchange | undefined;
  /** Whose upload the program is writing: a server may answer before it has all of it. */
  #uploading: Exchange | undefined;
  #spoken = false;
  /** A write went to the closed connection: its reset fails the next one. */
  #reset = false;
  /** The program's FIN is in. */
  #ended = false;
  /** The server is done with the connection. */
  #shut = false;
  /** How long the server waits for the next request. */
  #keepMs: number | undefined;
  #due: Due | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** The stream asked for more since it was last given something. */
  #wanted = false;
  #resume: (() => void) | undefined;
  /** The WebSocket the connection became: bytes go through as they are. */
  #tunnel: Duplex | undefined;

  constructor(line: Line, tools: WireTools) {
    this.#line = line;
    this.#tools = tools;
    this.#decoder = new Decoder(line, tools);
    this.#unwatch = line.onServerClose((gone) => {
      const idle = this.#exchange ? line.served()?.ended() : this.#spoken;
      if (!gone && (!idle || this.#decoder.partial)) return;
      this.#shut = true;
      this.#settle();
    });
  }

  /** Settles once `chunk` is read: an upload waits for its server. */
  async write(chunk: Buffer): Promise<void> {
    const { socket, activity, refusal } = this.#line;
    this.#spoken = true;
    const tunnel = this.#tunnel;
    if (tunnel)
      return new Promise((resolve) => {
        activity();
        tunnel.write(this.#tools.copy(chunk), () => resolve());
      });
    this.#arrived();
    if (this.#due === 'fin') {
      if (this.#reset) throw this.#tools.systemError('write', 'EPIPE', -32);
      this.#reset = true;
      return;
    }
    // What came behind a head in one write is read first: it may be refused.
    let due: Exchange | undefined;
    const start = (): void => {
      if (due) void this.#run(due);
      due = undefined;
    };
    try {
      // A copy: the program may reuse its buffer.
      for (const part of this.#decoder.write(this.#tools.copy(chunk) as Buffer)) {
        if (socket.destroyed) return;
        if (part === END) {
          this.#uploading?.uploaded();
          this.#uploading = undefined;
        } else if (part instanceof Uint8Array) {
          activity();
          start();
          await this.#uploading?.give(part);
          this.#arrived();
          if (socket.destroyed) throw this.#tools.systemError('write', 'ECANCELED', -125);
        } else {
          if (this.#exchange) throw refusal('pipelining');
          if (this.#shut) return;
          due =
            this.#exchange =
            this.#uploading =
              new Exchange(part, new this.#tools.AbortController(), () => {
                // Past its answer: the connection's end.
                if (this.#due !== 'next') return;
                this.#shut = true;
                this.#settle();
              });
          this.#settle();
        }
      }
      start();
      this.#settle();
    } catch (error) {
      this.#abort();
      throw error;
    }
  }

  /** What arrives starts the server's wait again. */
  #arrived(): void {
    if (this.#due !== 'next') return;
    this.#due = undefined;
    this.#settle();
  }

  #abort(): void {
    this.#exchange?.abort();
    this.#uploading?.abort();
  }

  /** The program's FIN: its writes are read. */
  final(done: (error?: Error) => void): void {
    const { refusal, served } = this.#line;
    this.#ended = true;
    if (this.#tunnel) return void this.#tunnel.end(() => done());
    this.#tools.turn(() => {
      // A server may answer before it has the whole of an upload.
      const answered = this.#shut || this.#uploading?.known;
      if (this.#decoder.partial && !answered) {
        done(refusal('incomplete'));
        return;
      }
      done();
      this.#tools.later(() => {
        if (this.#exchange) served()?.clientEnded();
        this.#settle(true);
      });
    });
  }

  read(): void {
    this.#wanted = true;
    this.#resume?.();
    this.#settle();
  }

  destroy(): void {
    this.#unwatch();
    clearTimeout(this.#timer);
    this.#abort();
    this.#tunnel?.destroy();
    this.#resume?.();
  }

  /** The one place that decides what comes next: the server's FIN, the end of a wait, or nothing. */
  #settle(inTurn = false): void {
    const { socket, refusal, http } = this.#line;
    if (socket.destroyed || this.#due === 'fin' || this.#tunnel) return;
    let due: Due | undefined;
    if (this.#exchange) due = undefined;
    else if (this.#shut || this.#ended) due = 'fin';
    // From its answer on, whatever the program has begun to write.
    else if (this.#keepMs) due = 'next';
    else if (this.#decoder.inHead) due = 'head';
    else if (!this.#spoken && this.#wanted && !http) due = 'greeting';
    if (due === 'fin' && !inTurn) {
      this.#tools.later(() => this.#settle(true));
      return;
    }
    if (due === this.#due) return;
    this.#due = due;
    clearTimeout(this.#timer);
    const wait = (ms: number | undefined, over: () => void): void => {
      this.#timer = setTimeout(over, ms);
      // The socket holds the process, not its clock.
      this.#timer.unref?.();
    };
    if (due === 'fin') this.#tools.peerEOF(socket);
    else if (due === 'head') wait(HEAD_MS, () => socket.destroy(refusal('incomplete')));
    else if (due === 'greeting') wait(GREETING_MS, () => socket.destroy(refusal('read')));
    else if (due === 'next')
      wait(this.#keepMs, () => {
        this.#shut = true;
        this.#settle(true);
      });
  }

  #turn(run: () => void): Promise<void> {
    return new Promise((resolve) =>
      this.#tools.turn(() => {
        try {
          if (!this.#line.socket.destroyed) run();
        } finally {
          resolve();
        }
      }),
    );
  }

  async #push(bytes: Uint8Array): Promise<void> {
    const { socket, activity } = this.#line;
    let room = true;
    await this.#turn(() => {
      activity();
      this.#wanted = false;
      room = socket.push(bytes);
    });
    if (room || this.#wanted || socket.destroyed) return;
    await new Promise<void>((resolve) => {
      this.#resume = resolve;
    });
  }

  async #run(exchange: Exchange): Promise<void> {
    const { signal, head } = exchange;
    const { method, path, headers } = head;
    const { socket, send, lost } = this.#line;
    const body = exchange.body();
    try {
      const interim = ({ status, statusText, headers }: PortHead): void => {
        let text = `HTTP/1.1 ${status} ${statusText}\r\n`;
        for (const [name, value] of headers) text += `${name}: ${value}\r\n`;
        void this.#push(this.#tools.bytes(`${text}\r\n`));
      };
      const refused = head.upgrade ? await this.#upgrade(exchange) : undefined;
      if (refused === null) return;
      const response = refused ?? (await send({ method, path, headers, body, signal, interim }));
      exchange.answered();
      if (socket.destroyed) await response.body?.cancel();
      else await this.#answer(exchange, response);
    } catch (error) {
      if (signal.aborted) return;
      const reason = lost(error);
      if (reason) await this.#turn(() => socket.destroy(reason));
      else await this.#broken(exchange);
    }
  }

  /** `client-upgrade.ts` speaks to a request; this socket's program reads the bytes. `null`: nothing to answer. */
  async #upgrade(exchange: Exchange): Promise<PortAnswer | undefined | null> {
    const { signal, head } = exchange;
    const { method, path, headers } = head;
    const { authority, upgrade } = this.#line;
    const refused = await new Promise<PortAnswer | undefined | null>((resolve, onFailure) => {
      signal.addEventListener('abort', () => resolve(null));
      upgrade({
        url: path.startsWith('/') ? authority.origin + path : authority.href,
        target: path,
        headers: Object.fromEntries(headers.map(([name, value]) => [name.toLowerCase(), value])),
        method,
        sent: headers,
        signal,
        onFailure,
        onEnd: () => void this.#turn(() => this.#over()),
        onUpgrade: (response, tunnel) => {
          const { statusMessage, rawHeaders } = response as {
            statusMessage: string;
            rawHeaders: string[];
          };
          let head = `HTTP/1.1 101 ${statusMessage}`;
          for (const [i, part] of rawHeaders.entries()) head += (i % 2 ? ': ' : '\r\n') + part;
          this.#turn(() => this.#become(`${head}\r\n\r\n`, tunnel)).then(() => resolve(null));
        },
      }).then(resolve, onFailure);
    });
    if (refused === undefined) this.#decoder.plain();
    else {
      // The connection is no more of those its HTTP server ends.
      this.#unwatch();
      this.#unwatch = () => exchange.abort();
    }
    return refused;
  }

  /** The server ended the connection: heard once the program has read what came before. */
  #over(): void {
    this.#shut = true;
    this.#settle(true);
  }

  #become(head: string, tunnel: Duplex): void {
    const { socket, activity } = this.#line;
    this.#tunnel = tunnel;
    this.#exchange = undefined;
    socket.push(this.#tools.bytes(head));
    // The bridge has no backpressure (`net/ws-bridge-flow-control`): a pause would lose what waits behind it.
    tunnel.on('data', (chunk) => {
      activity();
      socket.push(chunk);
    });
    tunnel.on('error', (error) => socket.destroy(error as Error));
    tunnel.on('close', () => {
      this.#tunnel = undefined;
      this.#over();
    });
    if (this.#ended) tunnel.end();
  }

  async #answer(exchange: Exchange, response: PortAnswer): Promise<void> {
    const { socket } = this.#line;
    const { first, close, empty, length, keepMs } = this.#frame(exchange.head, response);
    if (empty || !response.body) {
      await response.body?.cancel();
      return this.#finish(first, close, keepMs);
    }
    await this.#push(first);
    const reader = response.body.getReader();
    let left = length;
    // The last bytes of a known length wait until the body has ended well.
    let last: Uint8Array | undefined;
    while (!socket.destroyed) {
      const part = await reader.read().catch(() => null);
      if (socket.destroyed) return;
      if (part && !part.done) {
        const { value } = part;
        if (!value.length) continue;
        if (left === undefined) await this.#push(value);
        else if (left === null) await this.#push(this.#chunk(value));
        else {
          left -= value.length;
          if (left < 0) throw this.#line.refusal('responseLength');
          if (left > 0) await this.#push(value);
          else last = value;
        }
        continue;
      }
      if (part && left === null) return this.#finish(this.#tools.bytes('0\r\n\r\n'), close, keepMs);
      if (part && last) return this.#finish(last, close, keepMs);
      // A body cut short stays without its end, for the program's parser to tell.
      return this.#broken(exchange);
    }
  }

  #chunk(value: Uint8Array): Uint8Array {
    const { bytes, concat } = this.#tools;
    return concat([bytes(`${value.length.toString(16)}\r\n`), value, bytes('\r\n')]);
  }

  /** `length`: `null` in chunks, `undefined` up to the connection's end. */
  #frame({ method, close }: Head, response: PortAnswer) {
    const { bodyless, headerIn, shownHeaders, bytes } = this.#tools;
    const own = this.#line.kind === 'loopback';
    // Its server's socket wrote it, and ends the connection itself.
    const refused = this.#decoder.upgrade;
    const { status, statusText } = response;
    const shown = (own ? undefined : shownHeaders(method, response)) ?? response.headers;
    const connection = tokens(headerIn(shown, 'connection') ?? '');
    // A server of the project framed its answer itself.
    const dropped = own
      ? []
      : [...HOP, 'trailer', 'upgrade', 'set-cookie', 'proxy-authenticate', ...connection];
    let head = `HTTP/1.1 ${status} ${statusText}\r\n`;
    for (const [name, value] of shown)
      if (!dropped.includes(name.toLowerCase())) head += `${name}: ${value}\r\n`;
    const given = connection.includes('content-length') ? null : headerIn(shown, 'content-length');
    const none = !own && bodyless(method, status);
    const told = given !== null && /^\d+$/.test(given) ? Number(given) : null;
    const empty = none || !response.body || told === 0;
    // A raw `net.Server` of the project ends its connection with its one answer.
    const ends = own && headerIn(shown, 'connection') === null;
    const coded = headerIn(shown, 'transfer-encoding') ?? '';
    const chunked = !empty && told === null && (!own || /(?:^|\W)chunked(?:$|\W)/i.test(coded));
    const last =
      !refused &&
      (close ||
        ends ||
        connection.includes('close') ||
        (own && !empty && told === null && !chunked));
    if (!own) {
      // A parser still waits for the end of a 205. HEAD and 304 may tell the length of what they stand for.
      if (method !== 'HEAD' && status === 205) head += 'content-length: 0\r\n';
      else if (told !== null) head += `content-length: ${given}\r\n`;
      else if (chunked) head += 'transfer-encoding: chunked\r\n';
      else if (empty && !none) head += 'content-length: 0\r\n';
      head += last ? 'connection: close\r\n' : 'connection: keep-alive\r\n';
    }
    // Another process tells its `keepAliveTimeout` in whole seconds; its buffer is one.
    const limit = own ? /timeout=(\d+)/.exec(headerIn(shown, 'keep-alive') ?? '')?.[1] : undefined;
    const keepMs = refused
      ? undefined
      : (this.#line.served()?.keepMs() ?? (limit ? (Number(limit) + 1) * 1000 : undefined));
    const length = told === null && !chunked ? undefined : told;
    return { first: bytes(`${head}\r\n`), close: last, empty, length, keepMs };
  }

  /** The connection ended before the answer did. */
  #broken(exchange: Exchange): Promise<void> {
    const { socket } = this.#line;
    // Bytes the server never read: a reset, not a FIN.
    if (exchange.blocked)
      return this.#turn(() => socket.destroy(this.#tools.systemError('read', 'ECONNRESET', -104)));
    exchange.drop();
    return this.#finish(undefined, true);
  }

  #finish(bytes: Uint8Array | undefined, close: boolean, keepMs?: number): Promise<void> {
    const { socket, activity } = this.#line;
    return this.#turn(() => {
      // First: a write from inside `push` is the next request.
      this.#exchange = undefined;
      this.#shut ||= close;
      this.#keepMs = keepMs;
      activity();
      try {
        if (bytes) socket.push(bytes);
      } finally {
        this.#settle(true);
      }
    });
  }
}
