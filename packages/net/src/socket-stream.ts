import { EventEmitter, NotImplementedError, Readable, deferTick } from '@riftydev/io';

export type WriteCallback = (err?: Error) => void;

/** Transport pushes bytes. Keep ws's synchronous data delivery and buffer paused reads. */
export class SocketStream extends EventEmitter {
  readable = true;
  writable = true;
  destroyed = false;
  readonly #input = new Readable({ read() {} });
  readonly _readableState: Readable['_readableState'] = this.#input._readableState;
  // ws reads length for bufferedAmount. The transport queues no socket writes.
  readonly _writableState = {
    finished: false,
    destroyed: false,
    length: 0,
    errored: null as Error | null,
  };
  #paused = false;
  #pipes?: Readable;

  protected rejectWrite(cb?: WriteCallback): false {
    const err = this.destroyed
      ? Object.assign(new Error('write after destroy'), { code: 'ERR_STREAM_DESTROYED' })
      : Object.assign(new Error('write after end'), { code: 'ERR_STREAM_WRITE_AFTER_END' });
    deferTick(() => {
      cb?.(err);
      this.emit('error', err);
    });
    return false;
  }

  protected finishWriting(): void {
    if (!this.writable) return;
    this.writable = false;
    this._writableState.finished = true;
    this.emit('finish');
  }

  protected endInput(): void {
    this.#input.once('end', () => {
      this.readable = false;
      this.emit('end');
    });
    this.#input.push(null);
    if (!this.#input.readableLength) this.#input.read();
  }

  protected markDestroyed(err?: Error): void {
    this.destroyed = true;
    this.readable = this.writable = false;
    this._writableState.destroyed = true;
    this._writableState.errored = err ?? null;
    this.#input.destroy();
  }

  get errored(): Error | null {
    return this._writableState.errored;
  }

  get readableHighWaterMark(): number {
    return this.#input.readableHighWaterMark;
  }

  get readableEnded(): boolean {
    return this._readableState.endEmitted;
  }

  get readableDidRead(): boolean {
    return this._readableState.disturbed;
  }

  get writableEnded(): boolean {
    return this._writableState.finished;
  }

  protected receive(chunk: Uint8Array): void {
    if (this.listenerCount('data') > 0 && !this.#paused) {
      this._readableState.disturbed = true;
      this.emit('data', chunk);
    } else {
      this.#input.push(chunk);
      this.emit('readable');
    }
  }

  read(size?: number): unknown {
    return this.#input.read(size);
  }

  pause(): this {
    this.#paused = true;
    return this;
  }

  resume(): this {
    this.#paused = false;
    while (!this.#paused && this.#input.readableLength) this.emit('data', this.read());
    return this;
  }

  pipe<W extends Parameters<Readable['pipe']>[0]>(dest: W, options?: { end?: boolean }): W {
    this.#pipes ??= new Readable().wrap(this);
    const sink = this.#pipes.pipe(dest, options);
    this.resume();
    return sink;
  }
}

/** HTTP owns the wire. Only the message can write through fetch. */
export class HttpSocketStream extends SocketStream {
  write(): never {
    throw new NotImplementedError('http.socket.write', 'write to the HTTP message instead');
  }

  end(): never {
    throw new NotImplementedError('http.socket.end', 'end the HTTP message instead');
  }
}
