/**
 * The bytes a server writes to its connection → the fetch `Response` its client gets (ADR-0154):
 * the head resolves it, the body streams under backpressure, framing is taken off.
 */
import { NotImplementedError, bytesToString, unpooledCopy } from '@riftydev/io';
import { runTurn } from '@riftydev/io/internal';

export function connectionReset(): Error {
  return Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
}

/** One status per fetch exchange: an interim head has nowhere to go, and `Response` takes 200–599. */
export function refuseHead(head: string): void {
  const status = /^HTTP\/1\.1 (\d{3})/.exec(head)?.[1];
  if (!status || (Number(status) >= 200 && Number(status) < 600)) return;
  throw new NotImplementedError(
    `http.ServerResponse.${{ 100: 'writeContinue', 102: 'writeProcessing', 103: 'writeEarlyHints' }[status] ?? `status.${status}`}`,
    'a fetch/SW Response carries one status, 200 to 599',
  );
}

const latin1 = (bytes: Uint8Array): string => bytesToString(bytes, 'latin1');
function parseError(reason: string, code: string): Error {
  return Object.assign(new Error(`Parse Error: ${reason}`), { code });
}

/** After its size's worth of bytes a body is complete; `Infinity` ends with the connection. */
type Framing = 'head' | 'chunked' | 'sized' | 'done';

export interface ReplyHooks {
  /** Its last byte is in: the framing says so. */
  readonly whole: () => void;
  /** The client left, or its parser refused the bytes. */
  readonly gone: () => void;
}

export class Reply {
  readonly response: Promise<Response>;
  #answer!: { resolve(response: Response): void; reject(err: Error): void };
  #controller!: ReadableStreamDefaultController<Uint8Array>;
  readonly #body: ReadableStream<Uint8Array>;
  readonly #method: string;
  readonly #limit: number;
  readonly #hooks: ReplyHooks;
  #framing: Framing = 'head';
  #head: { bytes: Uint8Array; used: number; tail: number } | undefined;
  #left = 0;
  #line = '';
  #last = false;
  /** A chunk's bytes are taken, its line end is not. */
  #between = false;
  #dropped = false;
  #whole = false;
  /** Bytes of the body so far. */
  #given = 0;
  #broken: Error | undefined;
  #ready: ((err?: Error) => void) | undefined;

  constructor(method: string, highWaterMark: number, hooks: ReplyHooks) {
    this.#method = method;
    this.#hooks = hooks;
    const limit = Math.max(1, highWaterMark);
    this.#limit = limit;
    this.#body = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.#controller = controller;
        },
        // A pull also runs on start and when only some room opened.
        pull: (controller) => {
          if (controller.desiredSize !== limit) return;
          if (this.#broken) controller.error(this.#broken);
          else runTurn(() => this.settle());
        },
        cancel: () => {
          this.#framing = 'done';
          hooks.gone();
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: limit }),
    );
    this.response = new Promise((resolve, reject) => {
      this.#answer = { resolve, reject };
    });
    this.response.catch(() => {});
  }

  get started(): boolean {
    return this.#framing !== 'head';
  }

  /** The client has its whole body: it may leave. */
  get bodyWhole(): boolean {
    return this.#whole && !this.#dropped;
  }

  /** Bytes of the body its reader took. */
  get taken(): number {
    return this.#given - (this.#limit - (this.#controller.desiredSize ?? 0));
  }

  /** A write waits for the reader. */
  get blocked(): boolean {
    return this.#ready !== undefined;
  }

  write(bytes: Uint8Array): void {
    let rest = bytes;
    if (this.#framing === 'head') {
      const end = this.#readHead(bytes);
      if (!end) return;
      rest = bytes.subarray(end);
    }
    if (this.#framing === 'chunked') this.#dechunk(rest);
    else if (this.#framing === 'sized') this.#take(rest);
  }

  /** Bytes through CRLF CRLF in this write, or zero while the head is incomplete. */
  #readHead(bytes: Uint8Array): number {
    const length = bytes.byteLength;
    if (!length) return 0;
    const head = this.#head;
    let tail = head?.tail ?? 0;
    for (let i = 0; i < length; i++) {
      // Keep the last four bytes across writes. Stop before a possibly large body.
      tail = (tail << 8) | bytes[i]!;
      if (tail !== 0x0d0a0d0a) continue;
      const end = i + 1;
      if (head) {
        const prefix = latin1(head.bytes.subarray(0, head.used));
        this.#open((prefix + latin1(bytes.subarray(0, end))).slice(0, -4));
      } else this.#open(latin1(bytes.subarray(0, end - 4)));
      this.#head = undefined;
      return end;
    }

    // The writer can reuse its bytes. Grow geometrically even for bytewise writes.
    if (!head) {
      this.#head = { bytes: new Uint8Array(bytes), used: length, tail };
    } else {
      const used = head.used + length;
      if (used > head.bytes.length) {
        const next = new Uint8Array(Math.max(used, head.bytes.length * 2));
        next.set(head.bytes);
        head.bytes = next;
      }
      head.bytes.set(bytes, head.used);
      head.used = used;
      head.tail = tail;
    }
    return 0;
  }

  /** `done` at once while there is room, else when the reader has taken everything. */
  whenReady(done: (err?: Error) => void): void {
    if (this.#framing === 'done' || (this.#controller.desiredSize ?? 1) > 0) done();
    else this.#ready = done;
  }

  /** The connection closed: only an unsized body ends with it. */
  end(): void {
    if (this.#framing === 'done') return;
    if (this.#left === Number.POSITIVE_INFINITY) this.#done();
    else this.#fail(connectionReset());
  }

  /** Settle a write that waits for room: taken, or refused with `err`. */
  settle(err?: Error): void {
    const ready = this.#ready;
    this.#ready = undefined;
    ready?.(err);
  }

  #fail(err: Error): void {
    this.#head = undefined;
    this.#framing = 'done';
    this.#answer.reject(err);
    // The reader first gets what was sent.
    if (this.#controller.desiredSize === this.#limit) this.#controller.error(err);
    else this.#broken = err;
  }

  /** What the client's parser refuses ends the connection from its side. */
  #refuse(err: Error): void {
    this.#fail(err);
    this.settle();
    this.#hooks.gone();
  }

  #open(head: string): void {
    refuseHead(head);
    const [statusLine = '', ...lines] = head.split('\r\n');
    const [, code, statusText = ''] = /^HTTP\/1\.\d (\d{3}) ?(.*)$/.exec(statusLine) ?? [];
    if (!code) {
      this.#refuse(parseError('Expected HTTP/, RTSP/ or ICE/', 'HPE_INVALID_CONSTANT'));
      return;
    }
    const status = Number(code);
    const headers = new Headers();
    try {
      for (const line of lines) {
        // No colon: no name, refused as a bad one is.
        const colon = Math.max(0, line.indexOf(':'));
        headers.append(line.slice(0, colon), line.slice(colon + 1));
      }
    } catch {
      this.#refuse(parseError('Invalid header token', 'HPE_INVALID_HEADER_TOKEN'));
      return;
    }
    const none = this.#method === 'HEAD' || status === 204 || status === 304;
    // `Response` refuses a body on 205; the server may still frame one.
    this.#dropped = none || status === 205;
    const init = { status, statusText, headers };
    this.#answer.resolve(new Response(this.#dropped ? null : this.#body, init));
    if (none) this.#done();
    // As a browser reads them: chunked wins, a bad length is none (Node's client refuses both).
    else if (/(^|,)\s*chunked$/i.test(headers.get('transfer-encoding') ?? ''))
      this.#framing = 'chunked';
    else {
      this.#framing = 'sized';
      const length = /^(\d+)(, \1)*$/.exec(headers.get('content-length') ?? '')?.[1];
      this.#left = length ? Number(length) : Number.POSITIVE_INFINITY;
      if (this.#left === 0) this.#done();
    }
  }

  #take(bytes: Uint8Array): number {
    const part = bytes.subarray(0, this.#left);
    this.#left -= part.byteLength;
    // The program may reuse its buffer once the write is done.
    if (part.byteLength && !this.#dropped) {
      this.#given += part.byteLength;
      this.#controller.enqueue(unpooledCopy(part));
    }
    if (this.#left === 0 && this.#framing === 'sized') this.#done();
    return part.byteLength;
  }

  #dechunk(bytes: Uint8Array): void {
    for (let at = 0; at < bytes.byteLength && this.#framing !== 'done'; ) {
      if (this.#left > 0) {
        at += this.#take(bytes.subarray(at));
        continue;
      }
      const end = bytes.indexOf(10, at);
      this.#line += latin1(bytes.subarray(at, end === -1 ? undefined : end));
      if (end === -1) return;
      at = end + 1;
      const line = this.#line.trimEnd();
      this.#line = '';
      if (this.#last) {
        if (line) throw new NotImplementedError('http.ServerResponse.addTrailers');
        this.#done();
      } else if (line === '' && this.#between) {
        this.#between = false;
      } else if (!this.#between && /^[\da-f]+\s*(;|$)/i.test(line)) {
        this.#left = Number.parseInt(line, 16);
        this.#last = this.#left === 0;
        this.#between = !this.#last;
      } else {
        this.#refuse(parseError('Invalid character in chunk size', 'HPE_INVALID_CHUNK_SIZE'));
      }
    }
  }

  #done(): void {
    this.#framing = 'done';
    this.#whole = true;
    this.#controller.close();
    this.settle();
    this.#hooks.whole();
  }
}
