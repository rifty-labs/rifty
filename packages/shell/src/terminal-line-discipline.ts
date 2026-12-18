/**
 * One terminal's line discipline (ADR-0619): Linux n_tty with a PTY's default
 * termios (ICANON ECHO ECHOE ECHOK ECHOCTL ECHOKE ISIG IEXTEN ICRNL IXON IUTF8,
 * OPOST ONLCR) when cooked, libuv's raw mode (all input flags off) when raw.
 * The cooked path ports n_tty byte for byte (`drivers/tty/n_tty.c`: receive,
 * eraser, echo, overflow); readers take bytes through {@link StdinReader.read}.
 */
import type { StdinReader } from './types.ts';

export interface TerminalLineDisciplineHooks {
  /** Echo to the terminal itself, never to a redirected stdout. */
  echo(text: string): void;
  /** INTR with ISIG: SIGINT for the foreground job. */
  interrupt(): void;
  /** A special character rifty does not implement; the byte is consumed. */
  refuse(message: string): void;
}

const INTR = 0x03;
const EOF = 0x04;
const BS = 0x08;
const TAB = 0x09;
const NL = 0x0a;
const CR = 0x0d;
const START = 0x11;
const REPRINT = 0x12;
const STOP = 0x13;
const KILL = 0x15;
const LNEXT = 0x16;
const WERASE = 0x17;
const SUSP = 0x1a;
const QUIT = 0x1c;
const ERASE = 0x7f;
/** n_tty's read buffer: a canonical line overflows past it (last byte replaced). */
const N_TTY_BUF_SIZE = 4096;
/**
 * Unread input acked before the writer waits, in slots: a byte, or a cooked
 * EOF record (n_tty stores `^D` too). Holding input until read waits on the
 * read-demand stdin PR; the child's pipe and one chunk in flight add to it.
 */
const INPUT_BOUND = 65_536;

const UNSUPPORTED: Readonly<Record<number, string>> = {
  [QUIT]: '^\\ (SIGQUIT)',
  [SUSP]: '^Z (job control)',
  [STOP]: '^S (output flow control)',
};

/** The kernel's ctype: only 0-31 and DEL are control (0x80-0x9f are not). */
function iscntrl(byte: number): boolean {
  return byte < 0x20 || byte === 0x7f;
}

/** IUTF8. */
function isContinuation(byte: number): boolean {
  return (byte & 0xc0) === 0x80;
}

/** WERASE word byte: the kernel's Latin-1 `isalnum`, or `_` (BSD ALTWERASE). */
function isWordByte(byte: number): boolean {
  return (
    (byte >= 0x30 && byte <= 0x39) ||
    (byte >= 0x41 && byte <= 0x5a) ||
    (byte >= 0x61 && byte <= 0x7a) ||
    byte === 0x5f ||
    (byte >= 0xc0 && byte !== 0xd7 && byte !== 0xf7)
  );
}

export class TerminalLineDiscipline implements StdinReader {
  readonly #hooks: TerminalLineDisciplineHooks;
  #raw = false;
  /** Bytes ready for readers; `null` is a cooked EOF (one empty read). */
  readonly #ready: Array<Uint8Array | null> = [];
  /** {@link INPUT_BOUND} slots in `#ready`. */
  #readySlots = 0;
  readonly #readers: Array<(chunk: Uint8Array | null) => void> = [];
  readonly #waitingAcks: Array<(error?: Error) => void> = [];
  /** The canonical line: n_tty's read buffer from `canon_head`. */
  #line: number[] = [];
  #lnext = false;
  /** n_tty `column` / `canon_column`: the output column and where the line's echo began. */
  #column = 0;
  #canonColumn = 0;
  /** Columns as of the last echo flushed: ISIG drops the echo not yet flushed. */
  #flushedColumn = 0;
  #flushedCanonColumn = 0;
  #echoed: number[] = [];
  #ended = false;
  #aborted: Error | null = null;
  readonly #encoder = new TextEncoder();
  readonly #decoder = new TextDecoder();

  constructor(hooks: TerminalLineDisciplineHooks) {
    this.#hooks = hooks;
  }

  get raw(): boolean {
    return this.#raw;
  }

  /** `tty.ReadStream#setRawMode`: leaving canonical mode releases the pending line. */
  setRaw(raw: boolean): void {
    if (raw === this.#raw) return;
    this.#raw = raw;
    this.#lnext = false; // n_tty_set_termios on an ICANON change
    if (raw && this.#line.length > 0) this.#release(this.#takeLine());
  }

  /** Terminal output passed through, for the echo column (OPOST/ONLCR). */
  noteOutput(text: string): void {
    for (const byte of this.#encoder.encode(text)) this.#output(byte);
    this.#flushedColumn = this.#column;
    this.#flushedCanonColumn = this.#canonColumn;
  }

  /**
   * Keys from the terminal, acked once accepted, not once read: a pty master
   * write returns before the reader reads (ADR-0619 evidence write-ack.txt).
   * Past {@link INPUT_BOUND} unread the writer waits, as on a full pty; acks
   * stay in write order. `false` once input is closed.
   */
  write(data: Uint8Array, ack: (error?: Error) => void): boolean {
    if (this.#ended || this.#aborted) return false;
    if (this.#raw) this.#release(new Uint8Array(data));
    else {
      for (const byte of data) {
        // n_tty overflow: a full canonical line keeps taking bytes over its last one.
        if (this.#line.length >= N_TTY_BUF_SIZE) this.#line.pop();
        this.#receive(byte);
      }
      this.#flushEcho();
    }
    if (this.#readySlots > INPUT_BOUND || this.#waitingAcks.length > 0) {
      this.#waitingAcks.push(ack);
    } else ack();
    return true;
  }

  /**
   * Explicit input end, accepted at once: the pending line is released as a
   * `^D` would, then readers drain and see EOF forever.
   */
  end(ack: (error?: Error) => void): void {
    if (this.#aborted) {
      ack(this.#aborted);
      return;
    }
    if (!this.#ended && this.#line.length > 0) this.#release(this.#takeLine());
    this.#ended = true;
    // FIFO with the data acks a full buffer still holds.
    if (this.#waitingAcks.length > 0) this.#waitingAcks.push(ack);
    else ack();
    this.#serve();
  }

  abort(error: Error): void {
    if (this.#aborted) return;
    this.#aborted = error;
    this.#ended = true;
    this.#ready.length = 0;
    this.#readySlots = 0;
    for (const ack of this.#waitingAcks.splice(0)) ack(error);
    for (const reader of this.#readers.splice(0)) reader(null);
  }

  /** An aborted `signal` withdraws the read: no input goes to a reader that left. */
  read(signal?: AbortSignal): Promise<Uint8Array | null> {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve(null);
      const reader = (chunk: Uint8Array | null): void => {
        signal?.removeEventListener('abort', withdraw);
        resolve(chunk);
      };
      const withdraw = (): void => {
        const at = this.#readers.indexOf(reader);
        if (at >= 0) this.#readers.splice(at, 1);
        resolve(null);
      };
      signal?.addEventListener('abort', withdraw, { once: true });
      this.#readers.push(reader);
      this.#serve();
    });
  }

  #serve(): void {
    while (this.#readers.length > 0) {
      let chunk: Uint8Array | null;
      if (this.#ready.length > 0) chunk = this.#take();
      else if (this.#ended) chunk = null;
      else return;
      this.#readers.shift()?.(chunk);
    }
  }

  /** Non-canonical reads take every byte; canonical reads take one line. */
  #take(): Uint8Array | null {
    const first = this.#ready.shift() ?? null;
    if (first === null) {
      this.#taken(1);
      return null;
    }
    let chunk = first;
    if (this.#raw) {
      const parts = [first];
      while (this.#ready.length > 0 && this.#ready[0] !== null) {
        parts.push(this.#ready.shift() as Uint8Array);
      }
      if (parts.length > 1) {
        chunk = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
        let offset = 0;
        for (const part of parts) {
          chunk.set(part, offset);
          offset += part.length;
        }
      }
    }
    this.#taken(chunk.length);
    return chunk;
  }

  #taken(slots: number): void {
    this.#readySlots -= slots;
    if (this.#readySlots <= INPUT_BOUND) for (const ack of this.#waitingAcks.splice(0)) ack();
  }

  #release(chunk: Uint8Array | null): void {
    this.#ready.push(chunk);
    this.#readySlots += chunk ? chunk.length : 1;
    this.#serve();
  }

  #takeLine(): Uint8Array {
    const bytes = Uint8Array.from(this.#line);
    this.#line = [];
    return bytes;
  }

  /** n_tty `n_tty_receive_buf_standard` + `n_tty_receive_char_special`. */
  #receive(byte: number): void {
    if (this.#lnext) {
      this.#lnext = false;
      this.#store(byte);
      return;
    }
    switch (byte) {
      case START:
        return; // IXON: output is never stopped, so START is consumed alone.
      case STOP:
        this.#hooks.refuse(`rifty: terminal ${UNSUPPORTED[byte]} is not supported\r\n`);
        return;
      case INTR:
        this.#signal();
        this.#hooks.interrupt();
        return;
      case QUIT:
      case SUSP:
        // No signal is sent, so typed input is kept.
        this.#echoChar(byte);
        this.#flushEcho();
        this.#hooks.refuse(`rifty: terminal ${UNSUPPORTED[byte]} is not supported\r\n`);
        return;
    }
    const mapped = byte === CR ? NL : byte; // ICRNL
    switch (mapped) {
      case ERASE:
      case WERASE:
      case KILL:
        this.#eraser(mapped);
        return;
      case LNEXT:
        this.#lnext = true;
        this.#echoRaw(0x5e); // '^'
        this.#echoRaw(BS);
        return;
      case REPRINT:
        this.#echoChar(REPRINT);
        this.#echoRaw(NL);
        for (const stored of this.#line) this.#echoChar(stored);
        return;
      case NL:
        this.#echoRaw(NL);
        this.#line.push(NL);
        this.#release(this.#takeLine());
        return;
      case EOF:
        // The EOF byte takes a slot (overflow counts it) and is never read.
        this.#release(this.#line.length > 0 ? this.#takeLine() : null);
        return;
    }
    this.#store(mapped);
  }

  /** n_tty `n_tty_receive_char`: echo (marking the line's first column), queue. */
  #store(byte: number): void {
    if (this.#line.length === 0) this.#canonColumn = this.#column;
    this.#echoChar(byte);
    this.#line.push(byte);
  }

  /** n_tty `isig` (no NOFLSH): drop unflushed echo and pending input, then echo. */
  #signal(): void {
    this.#echoed = [];
    this.#column = this.#flushedColumn;
    this.#canonColumn = this.#flushedCanonColumn;
    this.#line = [];
    this.#lnext = false;
    this.#ready.length = 0;
    this.#readySlots = 0;
    for (const ack of this.#waitingAcks.splice(0)) ack();
    this.#echoChar(INTR);
    this.#flushEcho();
  }

  /** n_tty `eraser` with ECHO ECHOE ECHOK ECHOKE ECHOCTL IUTF8. */
  #eraser(kind: number): void {
    let seenAlnums = 0;
    while (this.#line.length > 0) {
      let head = this.#line.length;
      let byte: number;
      do {
        head--;
        byte = this.#line[head] as number;
      } while (isContinuation(byte) && head > 0);
      if (isContinuation(byte)) break; // never erase part of a character
      if (kind === WERASE) {
        if (isWordByte(byte)) seenAlnums++;
        else if (seenAlnums > 0) break;
      }
      this.#line.length = head;
      if (byte === TAB) this.#eraseTab();
      else {
        if (iscntrl(byte)) this.#echoBackspace();
        this.#echoBackspace();
      }
      if (kind === ERASE) break;
    }
  }

  /** `echo_erase_tab`: back to the tab stop the columns before it imply. */
  #eraseTab(): void {
    let columns = 0;
    let afterTab = false;
    for (let at = this.#line.length - 1; at >= 0; at--) {
      const byte = this.#line[at] as number;
      if (byte === TAB) {
        afterTab = true;
        break;
      }
      if (iscntrl(byte)) columns += 2;
      else if (!isContinuation(byte)) columns++;
    }
    if (!afterTab) columns += this.#canonColumn;
    for (let n = 8 - (columns & 7); n > 0; n--) this.#echoRaw(BS);
  }

  #echoBackspace(): void {
    this.#echoRaw(BS);
    this.#echoRaw(0x20);
    this.#echoRaw(BS);
  }

  /** `echo_char`: ECHOCTL shows a control byte as `^X`. */
  #echoChar(byte: number): void {
    if (iscntrl(byte) && byte !== TAB) {
      this.#echoed.push(0x5e, byte ^ 0x40);
      this.#column += 2;
    } else this.#echoRaw(byte);
  }

  #echoRaw(byte: number): void {
    if (byte === NL) this.#echoed.push(CR); // ONLCR
    this.#echoed.push(byte);
    this.#output(byte);
  }

  /** `do_output_char`'s column bookkeeping (OPOST ONLCR, no tab expansion). */
  #output(byte: number): void {
    if (byte === NL || byte === CR) {
      this.#column = 0;
      this.#canonColumn = 0;
    } else if (byte === TAB) this.#column = (this.#column | 7) + 1;
    else if (byte === BS) this.#column = Math.max(0, this.#column - 1);
    else if (!iscntrl(byte) && !isContinuation(byte)) this.#column++;
  }

  #flushEcho(): void {
    this.#flushedColumn = this.#column;
    this.#flushedCanonColumn = this.#canonColumn;
    if (this.#echoed.length === 0) return;
    const bytes = Uint8Array.from(this.#echoed);
    this.#echoed = [];
    // Streaming: a lead byte waits for its continuation, as the emulator does.
    const text = this.#decoder.decode(bytes, { stream: true });
    if (text) this.#hooks.echo(text);
  }
}
