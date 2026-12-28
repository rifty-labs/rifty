/**
 * The bytes a server writes to its connection → the answer its client gets (ADR-0154):
 * the head resolves it, the body streams under backpressure, framing is taken off.
 */
import {
  NotImplementedError,
  bytesToString,
  deferTask,
  unpooledConcat,
  unpooledCopy,
} from '@riftydev/io';
import { type PortAnswer, type PortHead, headerIn, isInterim } from '../port-exchange.ts';
import { isHttpToken, parseError } from './client-headers.ts';
import { framingError } from './methods.ts';

export function connectionReset(): Error {
  return Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
}

/**
 * For a client with fetch's `Response`: an interim head has nowhere to go, and it takes 200–599. A
 * program takes any but an upgrade, which needs a connection of bytes.
 */
export function refuseHead(head: string, program: boolean): void {
  const status = /^HTTP\/1\.1 (\d{3})/.exec(head)?.[1];
  if (!status || (Number(status) >= 200 && Number(status) < 600)) return;
  if (
    program &&
    !(status === '101' && /^upgrade:/im.test(head) && /^connection:.*upgrade/im.test(head))
  )
    return;
  throw new NotImplementedError(
    `http.ServerResponse.${{ 100: 'writeContinue', 102: 'writeProcessing', 103: 'writeEarlyHints' }[status] ?? `status.${status}`}`,
    'a fetch/SW Response carries one status, 200 to 599',
  );
}

const VERSION = /^HTTP\/(?:0\.9|1\.[01]|2\.0) /;

const latin1 = (bytes: Uint8Array): string => bytesToString(bytes, 'latin1');

function badStatusLine(line: string): Error {
  if (!line.startsWith('HTTP/'))
    return parseError('Expected HTTP/, RTSP/ or ICE/', 'HPE_INVALID_CONSTANT');
  if (!VERSION.test(line)) return parseError('Invalid HTTP version', 'HPE_INVALID_VERSION');
  const reason = / \d{3}/.test(line) ? 'Invalid response status' : 'Invalid status code';
  return parseError(reason, 'HPE_INVALID_STATUS');
}

/** After its size's worth of bytes a body is complete; `Infinity` ends with the connection. */
type Framing = 'head' | 'chunked' | 'sized' | 'done';

export interface ReplyHooks {
  /** Its last byte is in: the framing says so. */
  readonly whole: () => void;
  /** The client left, or its parser refused the bytes. */
  readonly gone: () => void;
  /** The client is a program: it takes any head. Else it has fetch's `Response`. */
  readonly interim?: ((head: PortHead) => void) | undefined;
}

export class Reply {
  readonly response: Promise<PortAnswer>;
  #answer!: { resolve(response: PortAnswer): void; reject(err: Error): void };
  #controller!: ReadableStreamDefaultController<Uint8Array>;
  readonly #body: ReadableStream<Uint8Array>;
  readonly #method: string;
  readonly #limit: number;
  readonly #hooks: ReplyHooks;
  #framing: Framing = 'head';
  #head: Uint8Array | undefined;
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
          if (this.#broken) {
            controller.error(this.#broken);
            return;
          }
          const ready = this.#ready;
          // In a turn of its own: the stream would keep what the program's callback throws. The
          // reader may pull again before it, the program then write again in it.
          if (ready) deferTask(() => this.#ready === ready && this.settle());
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
      rest = this.#head ? unpooledConcat([this.#head, rest]) : rest;
      // Node's parser passes line ends before a head.
      if (this.#hooks.interim) while (rest[0] === 13 || rest[0] === 10) rest = rest.subarray(1);
      let end = -1;
      // By bytes: a body in the same piece may be long.
      do end = rest.indexOf(13, end + 1);
      while (end !== -1 && latin1(rest.subarray(end, end + 4)) !== '\r\n\r\n');
      if (end === -1) {
        this.#head = unpooledCopy(rest);
        return;
      }
      const head = latin1(rest.subarray(0, end));
      rest = rest.subarray(end + 4);
      if (this.#open(head)) {
        this.#head = undefined;
        if (rest.byteLength) this.write(rest);
        return;
      }
    }
    if (this.#framing === 'chunked') this.#dechunk(rest);
    else if (this.#framing === 'sized') this.#take(rest);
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
    else if (this.#head && !'HTTP/'.startsWith(latin1(this.#head.subarray(0, 5))))
      this.#refuse(badStatusLine(''));
    else this.#fail(connectionReset());
  }

  /** Settle a write that waits for room: taken, or refused with `err`. */
  settle(err?: Error): void {
    const ready = this.#ready;
    this.#ready = undefined;
    ready?.(err);
  }

  #fail(err: Error): void {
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

  /** `true`: another head follows. */
  #open(head: string): boolean {
    const { interim } = this.#hooks;
    refuseHead(head, !!interim);
    const [statusLine = '', ...lines] = head.split('\r\n');
    // fetch's client takes `200OK`, Node's parser does not.
    const [, code, statusText = ''] =
      (interim ? /^\S+ (\d{3})(?: (.*))?$/ : /^HTTP\/1\.\d (\d{3}) ?(.*)$/).exec(statusLine) ?? [];
    if (!code || (interim && !VERSION.test(statusLine))) {
      this.#refuse(badStatusLine(statusLine));
      return false;
    }
    const status = Number(code);
    const headers = lines.map((line): [string, string] => {
      // No colon: no name, refused as a bad one is.
      const colon = Math.max(0, line.indexOf(':'));
      return [line.slice(0, colon), line.slice(colon + 1).replace(/^[\t ]+|[\t ]+$/g, '')];
    });
    const badName = headers.some(([name]) => !isHttpToken(name));
    const badValue = interim ? /[^\t -~\x80-\xff]/ : /[\0\r\n]/;
    if (badName || headers.some(([, value]) => badValue.test(value))) {
      const reason = badName || !interim ? 'Invalid header token' : 'Invalid header value char';
      this.#refuse(parseError(reason, 'HPE_INVALID_HEADER_TOKEN'));
      return false;
    }
    const misframed = interim && framingError(headers, true);
    if (misframed) {
      this.#refuse(misframed);
      return false;
    }
    if (interim && isInterim(status)) {
      interim({ status, statusText, headers });
      return true;
    }
    const none = this.#method === 'HEAD' || [101, 204, 304].includes(status);
    // `Response` refuses a body on 205; the server may still frame one.
    this.#dropped = none || (!interim && status === 205);
    this.#answer.resolve({ status, statusText, headers, body: this.#dropped ? null : this.#body });
    if (none) this.#done();
    // As a browser reads them: chunked wins, a bad length is none.
    else if (/(^|,)\s*chunked$/i.test(headerIn(headers, 'transfer-encoding') ?? ''))
      this.#framing = 'chunked';
    else {
      this.#framing = 'sized';
      const length = /^(\d+)(, \1)*$/.exec(headerIn(headers, 'content-length') ?? '')?.[1];
      this.#left = length ? Number(length) : Number.POSITIVE_INFINITY;
      if (this.#left === 0) this.#done();
    }
    return false;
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
