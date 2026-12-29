/** The body a `ClientRequest` sends: the stream its transport reads, and Node's backpressure over it. */
import { deferTask, deferTick } from '@riftydev/io';
import { connResetException, kError } from './client-connection.ts';
import type { ClientRequest } from './client-request.ts';
import { socketRefusal } from './client-socket.ts';

/** OutgoingMessage's `kHighWaterMark`: `getDefaultHighWaterMark()`; `options.highWaterMark` unread. */
const HIGH_WATER_MARK = 64 * 1024;

export class RequestBody {
  stream: ReadableStream<Uint8Array> | null = null;
  #controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  #closed = false;
  /** The server ended its connection before it had the body. */
  cut = false;
  written = 0;
  /** The head's `Content-Length`. */
  length = Number.NaN;
  needDrain = false;
  /** The exchange has begun. */
  started = false;
  readonly #request: ClientRequest;

  constructor(request: ClientRequest) {
    this.#request = request;
  }

  /** It has all its `Content-Length` says; without one only `end()` ends it. */
  get whole(): boolean {
    return this.written >= this.length;
  }

  /** Bytes the connection has not taken. */
  get queued(): number {
    return HIGH_WATER_MARK - (this.#controller?.desiredSize ?? HIGH_WATER_MARK);
  }

  /** The request goes over a socket of the program's own. */
  drop(): void {
    this.stream = this.#controller = null;
  }

  open(): ReadableStream<Uint8Array> {
    if (this.stream !== null) return this.stream;
    this.stream = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.#controller = controller;
        },
        pull: () => {
          if (!this.needDrain) return;
          deferTask(() => {
            if (!this.needDrain || this.#request.finished || !this.#request.socket?.writable)
              return;
            this.needDrain = false;
            this.#request.emit('drain');
          });
        },
        // The server's connection ended; with the whole body there, it was not cut.
        cancel: () => {
          this.#closed = true;
          this.cut = !this.whole;
          if (this.cut && this.#request.res?.complete) this.#request.socket?.peerEnded();
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: HIGH_WATER_MARK }),
    );
    return this.stream;
  }

  write(buf: Uint8Array): boolean {
    if (this.started && this.stream === null) {
      deferTick(() =>
        this.#request.emit(
          'error',
          socketRefusal(
            'write',
            'flushHeaders() sent this request without a body; fetch cannot add one afterwards',
          ),
        ),
      );
      return false;
    }
    if (this.#request.socket?.destroyed) return false;
    this.open();
    const ctrl = this.#controller;
    if (ctrl === null || this.#closed) return false;
    if (buf.byteLength > 0) {
      this.written += buf.byteLength;
      this.#request.socket?.activity();
      ctrl.enqueue(buf);
    }
    // `_writeRaw`: `outputSize < kHighWaterMark` with this chunk (an empty one too) queued.
    if ((ctrl.desiredSize ?? 1) <= 0) {
      this.needDrain = true;
      return false;
    }
    return true;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#request.socket?.activity();
    this.#controller?.close();
  }

  /** The socket ended or was destroyed before the request did: the body the transport reads breaks off. */
  fail(): void {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#controller?.error(this.#request[kError] ?? connResetException('socket hang up'));
    } catch {
      /* controller already closed */
    }
  }
}
