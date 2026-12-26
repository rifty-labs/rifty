/**
 * The bytes of a socket as HTTP/1.1 exchanges: what the program writes is read as requests, each one
 * goes the way of `node:http`'s, its answer comes back as bytes. Loaded with the first byte
 * (`socket.ts`), and imports nothing: a bundler that keeps one file (the isolate's) wraps in a call
 * all that an `import()` reaches.
 */
import type { Buffer, Duplex } from '@riftydev/io';
import type { SocketPeer } from './connect-options.ts';

type Pair = readonly [name: string, value: string];

export interface WireRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: readonly Pair[];
  readonly body: ReadableStream<Uint8Array> | null;
  readonly signal: AbortSignal;
}

/** The socket's side of it. */
export interface Line {
  readonly socket: Duplex;
  /** `registry`: the mapped npm registry, with rules of its own. */
  readonly kind: SocketPeer;
  /** Of the peer; outside the only `Host` a request may name. */
  readonly authority: URL;
  readonly send: (request: WireRequest) => Promise<Response>;
  /** The connection was lost: with its error, or as the server's FIN without one. */
  readonly lost: (error: unknown) => Error | undefined;
  readonly refusal: (feature: string) => Error;
  readonly activity: () => void;
  /** An HTTP server for all that is known: it will not speak first. */
  readonly http: boolean;
  /** The server gave the port up; `gone`: with its process, or as good as. */
  readonly onServerClose: (closed: (gone: boolean) => void) => () => void;
}

export interface WireTools {
  readonly bytes: (text: string) => Buffer;
  readonly concat: (parts: Uint8Array[]) => Uint8Array;
  readonly copy: (part: Uint8Array) => Uint8Array;
  readonly isToken: (name: string) => boolean;
  readonly methods: readonly string[];
  readonly maxHeaderSize: number;
  readonly bodyless: (method: string, status: number) => boolean;
  readonly shownHeaders: (method: string, response: Response) => Headers | undefined;
  readonly peerEOF: (socket: Duplex) => void;
  /** A turn of its own: what a listener throws there is the program's uncaught exception. */
  readonly turn: (run: () => void) => void;
}

/** The registry's: Chromium buffers an upload whole. */
const REGISTRY_UPLOAD = 16 * 1024 * 1024;
/** Of an upload its server has not read. */
const UPLOAD_ROOM = 64 * 1024;
/** Of requests that wait for the answers before them: about what Node's kernel takes. */
const QUEUE_ROOM = 2.5 * 1024 * 1024;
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
}

const tokens = (value: string): string[] =>
  value
    .toLowerCase()
    .split(',')
    .map((token) => token.trim());
/** The connection's own: the browser frames what it sends itself. */
const HOP = ['connection', 'content-length', 'host', 'keep-alive', 'te', 'transfer-encoding'];

/** Origin-form requests, one behind another. */
class Decoder {
  readonly #line: Line;
  readonly #tools: WireTools;
  #text = '';
  #target: { method: string; path: string } | undefined;
  readonly #fields: string[] = [];
  #headBytes = 0;
  #state: 'head' | 'size' | 'data' | 'delimiter' | 'end' = 'head';
  #left = 0;
  #chunked = false;
  #uploaded = 0;

  constructor(line: Line, tools: WireTools) {
    this.#line = line;
    this.#tools = tools;
  }

  /** In the middle of a request. */
  get partial(): boolean {
    return this.#state !== 'head' || this.#headBytes > 0;
  }

  /** In the middle of a request's head. */
  get inHead(): boolean {
    return this.#state === 'head' && this.#headBytes > 0;
  }

  *write(chunk: Buffer): Generator<Head | Uint8Array | typeof END, void, void> {
    for (let at = 0; at < chunk.length; ) {
      if (this.#state === 'data') {
        const part = chunk.subarray(at, at + this.#left);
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
    if (!path.startsWith('/') || /[#\\]/.test(path) || (this.#registry && path.startsWith('//')))
      throw refusal('target');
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
    // The browser sends its own `Host`: another one, of a virtual host or for an address, would be lost.
    if (kind !== 'loopback') {
      const host = all('host').join().toLowerCase();
      const port = authority.port || (authority.protocol === 'https:' ? '443' : '80');
      if (host !== authority.host && host !== `${authority.hostname}:${port}`)
        throw refusal('host');
    }
    const connection = tokens(all('connection').join());
    if (all('upgrade').length || connection.includes('upgrade')) throw refusal('upgrade');
    if (all('expect').length) throw refusal('expect');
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
    if (body && (method === 'GET' || method === 'HEAD')) throw refusal('body');
    if (body) this.#state = this.#chunked ? 'size' : 'data';
    return {
      method,
      path,
      headers:
        kind === 'loopback'
          ? headers
          : headers.filter(([name]) => !HOP.includes(name.toLowerCase())),
      close: connection.includes('close'),
      body,
    };
  }
}

class Exchange {
  readonly #abort = new AbortController();
  readonly head: Head;
  /** Its answer is with the program. */
  readonly over: Promise<void>;
  finish!: () => void;
  #upload: ReadableStreamDefaultController<Uint8Array> | undefined;
  #room: (() => void) | undefined;

  constructor(head: Head) {
    this.head = head;
    this.over = new Promise((resolve) => {
      this.finish = resolve;
    });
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
        pull: () => this.#room?.(),
        // The server wants no more of it: the rest is read and dropped.
        cancel: () => void this.#dropUpload(),
      },
      new ByteLengthQueuingStrategy({ highWaterMark: UPLOAD_ROOM }),
    );
  }

  #dropUpload(): ReadableStreamDefaultController<Uint8Array> | undefined {
    const upload = this.#upload;
    this.#upload = undefined;
    this.#room?.();
    return upload;
  }

  async give(part: Uint8Array): Promise<void> {
    this.#upload?.enqueue(part);
    if (this.#upload && (this.#upload.desiredSize ?? 1) <= 0)
      await new Promise<void>((resolve) => {
        this.#room = resolve;
      });
  }

  uploaded(): void {
    this.#dropUpload()?.close();
  }

  abort(): void {
    this.#abort.abort();
    const reset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    this.#dropUpload()?.error(reset);
    this.finish();
  }
}

export class Wire {
  readonly #line: Line;
  readonly #tools: WireTools;
  readonly #decoder: Decoder;
  readonly #unwatch: () => void;
  #exchange: Exchange | undefined;
  /** Whose upload the program is writing: a server may answer before it has all of it. */
  #uploading: Exchange | undefined;
  /** The server's FIN is out, or due behind the answer. */
  #closing = false;
  #spoken = false;
  /** Of the silence: the server's greeting, or the next request. */
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** The stream asked for more since it was last given something. */
  #wanted = false;
  #resume: (() => void) | undefined;
  /** Writes not read to their end, one behind another, and what they hold. */
  #writes = 0;
  #held = 0;
  #reading: Promise<void> = Promise.resolve();
  /** A request behind one that is not answered yet. */
  #queued = false;
  /** Tells the program its write went out. */
  #tell: (() => void) | undefined;
  /** The program's FIN is in. */
  #ended = false;

  constructor(line: Line, tools: WireTools) {
    this.#line = line;
    this.#tools = tools;
    this.#decoder = new Decoder(line, tools);
    // Node's server ends its idle connections as it closes.
    this.#unwatch = line.onServerClose((gone) => {
      if ((this.#spoken || gone) && !this.#exchange && !this.#decoder.partial)
        this.#tools.turn(() => this.#eof());
    });
  }

  /** Settles once `chunk` went out: read, or waiting behind an answer the program has yet to take. */
  write(chunk: Buffer): Promise<void> {
    this.#spoken = true;
    this.#wait();
    // A copy: the program may reuse its buffer.
    const bytes = this.#tools.copy(chunk) as Buffer;
    this.#writes++;
    this.#held += bytes.length;
    return new Promise((resolve, reject) => {
      let told = false;
      this.#tell = () => {
        told = true;
        resolve();
      };
      if (this.#queued) this.#admit();
      const over = (): void => {
        this.#writes--;
        this.#held -= bytes.length;
      };
      const reading =
        this.#writes > 1 ? this.#reading.then(() => this.#read(bytes)) : this.#read(bytes);
      this.#reading = reading.then(
        () => {
          over();
          resolve();
        },
        (error) => {
          over();
          this.#abort();
          if (told) this.#line.socket.destroy(error as Error);
          else reject(error);
        },
      );
    });
  }

  #admit(): void {
    if (this.#held <= QUEUE_ROOM) this.#tell?.();
  }

  async #read(bytes: Buffer): Promise<void> {
    const { socket, kind, refusal } = this.#line;
    // What came behind a head in one write is read first: it may be refused.
    let due: Exchange | undefined;
    const start = (): void => {
      if (due) void this.#run(due);
      due = undefined;
    };
    for (const part of this.#decoder.write(bytes)) {
      if (socket.destroyed) return;
      if (part === END) {
        this.#uploading?.uploaded();
        this.#uploading = undefined;
      } else if (part instanceof Uint8Array) {
        this.#line.activity();
        start();
        await this.#uploading?.give(part);
      } else {
        if (kind === 'registry' && (this.#exchange || this.#closing)) throw refusal('pipelining');
        start();
        if (this.#exchange) {
          this.#queued = true;
          this.#admit();
          await this.#exchange.over;
          this.#queued = false;
        }
        if (this.#closing || socket.destroyed) return;
        due = this.#exchange = this.#uploading = new Exchange(part);
      }
    }
    start();
    if (this.#decoder.inHead) this.#wait(HEAD_MS, () => socket.destroy(refusal('incomplete')));
  }

  #abort(): void {
    this.#exchange?.abort();
    this.#uploading?.abort();
  }

  /** The program's FIN. */
  final(done: (error?: Error) => void): void {
    this.#ended = true;
    // The peer's FIN answers it, behind the last answer.
    const over = (): void => {
      if (!this.#exchange) this.#tools.turn(() => this.#eof());
    };
    // A server may answer and close before it has the whole of it.
    const cut = () =>
      this.#decoder.partial && !this.#closing ? this.#line.refusal('incomplete') : undefined;
    if (this.#writes === 0) {
      const error = cut();
      done(error);
      if (!error) over();
      return;
    }
    done();
    this.#reading = this.#reading.then(() => {
      const error = cut();
      if (error) this.#line.socket.destroy(error);
      else over();
    });
  }

  read(): void {
    this.#wanted = true;
    this.#resume?.();
    if (this.#spoken || this.#timer !== undefined || this.#line.http) return;
    this.#wait(GREETING_MS, () => this.#line.socket.destroy(this.#line.refusal('read')));
  }

  destroy(): void {
    this.#unwatch();
    this.#wait();
    this.#abort();
    this.#resume?.();
  }

  #wait(ms?: number, run?: () => void): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (run === undefined) return;
    this.#timer = setTimeout(run, ms);
    // The socket holds the process, not its clock.
    this.#timer.unref?.();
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

  #eof(): void {
    if (this.#line.socket.destroyed) return;
    this.#closing = true;
    this.#tools.peerEOF(this.#line.socket);
  }

  async #run(exchange: Exchange): Promise<void> {
    const { signal, head } = exchange;
    const { method, path, headers } = head;
    const { socket, send, lost } = this.#line;
    const body = exchange.body();
    try {
      const response = await send({ method, path, headers, body, signal });
      if (socket.destroyed) await response.body?.cancel();
      else await this.#answer(exchange, response);
    } catch (error) {
      if (signal.aborted) return;
      const reason = lost(error);
      await this.#turn(() => {
        if (reason) socket.destroy(reason);
        else this.#eof();
      });
      exchange.finish();
    }
  }

  async #answer(exchange: Exchange, response: Response): Promise<void> {
    const { socket } = this.#line;
    const { first, close, empty, length, idle } = this.#frame(exchange.head, response);
    if (empty || !response.body) {
      await response.body?.cancel();
      return this.#finish(exchange, first, close, idle);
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
      if (part && left === null)
        return this.#finish(exchange, this.#tools.bytes('0\r\n\r\n'), close, idle);
      if (part && last) return this.#finish(exchange, last, close, idle);
      // A body cut short stays without its end, for the program's parser to tell.
      await this.#turn(() => this.#eof());
      exchange.finish();
      return;
    }
  }

  #chunk(value: Uint8Array): Uint8Array {
    const { bytes, concat } = this.#tools;
    return concat([bytes(`${value.length.toString(16)}\r\n`), value, bytes('\r\n')]);
  }

  /** `length`: `null` in chunks, `undefined` up to the connection's end. */
  #frame({ method, close }: Head, response: Response) {
    const { bodyless, shownHeaders, bytes } = this.#tools;
    const own = this.#line.kind === 'loopback';
    const { status, statusText } = response;
    const shown = (own ? undefined : shownHeaders(method, response)) ?? response.headers;
    const connection = tokens(shown.get('connection') ?? '');
    const dropped = own
      ? ['connection', 'content-length', 'transfer-encoding']
      : [...HOP, 'trailer', 'upgrade', 'set-cookie', 'proxy-authenticate', ...connection];
    let head = `HTTP/1.1 ${status} ${statusText}\r\n`;
    for (const [name, value] of shown) if (!dropped.includes(name)) head += `${name}: ${value}\r\n`;
    const given = connection.includes('content-length') ? null : shown.get('content-length');
    const none = bodyless(method, status);
    const told = given !== null && /^\d+$/.test(given) ? Number(given) : null;
    const empty = none || !response.body || told === 0;
    // A raw `net.Server` of the project ends its connection with its one answer.
    const ends = own && !shown.has('connection');
    const chunked = !empty && told === null && (!ends || shown.has('transfer-encoding'));
    // A parser still waits for the end of a 205. HEAD and 304 may tell the length of what they stand for.
    if (method !== 'HEAD' && status === 205) head += 'content-length: 0\r\n';
    else if (told !== null) head += `content-length: ${given}\r\n`;
    else if (chunked) head += 'transfer-encoding: chunked\r\n';
    else if (empty && !none) head += 'content-length: 0\r\n';
    const last = close || ends || connection.includes('close');
    if (!ends) head += last ? 'connection: close\r\n' : 'connection: keep-alive\r\n';
    const idle = own ? /timeout=(\d+)/.exec(shown.get('keep-alive') ?? '')?.[1] : undefined;
    const length = told === null && !chunked ? undefined : told;
    return { first: bytes(`${head}\r\n`), close: last, empty, length, idle };
  }

  #finish(exchange: Exchange, bytes: Uint8Array, close: boolean, idle?: string): Promise<void> {
    const { socket, activity } = this.#line;
    return this.#turn(() => {
      // A write or an end from inside `push` is the next request's.
      const eof = close || (this.#ended && this.#writes === 0);
      this.#closing = eof;
      this.#exchange = undefined;
      activity();
      // `keepAliveTimeout`, told in whole seconds, and its buffer of one.
      if (idle && !eof) this.#wait((Number(idle) + 1) * 1000, () => this.#eof());
      try {
        socket.push(bytes);
      } finally {
        exchange.finish();
        if (eof) this.#eof();
      }
    });
  }
}
