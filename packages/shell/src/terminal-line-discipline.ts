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
 * Input held for the program, in slots (a byte, or the EOF mark a `^D` leaves),
 * released or still on the canonical line: past this a write is not acked until
 * reads bring it back. The one buffer: a child's fd 0 takes bytes only when it reads.
 */
const INPUT_BOUND = 65_536;
/** libuv's read size: one read returns at most this many bytes. */
const READ_SIZE = 65_536;

const UNSUPPORTED: Readonly<Record<number, string>> = {
  [QUIT]: '^\\ (SIGQUIT)',
  [SUSP]: '^Z (job control)',
  [STOP]: '^S (output flow control)',
};

const NUL_BYTE = new Uint8Array(1);

function concat(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0] as Uint8Array;
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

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

/** Released input; `eof`: a `^D` ended it (n_tty's EOF mark, one slot). */
interface Released {
  readonly bytes: Uint8Array;
  readonly eof: boolean;
}

interface Reader {
  readonly limit: number;
  readonly deliver: (chunk: Uint8Array | null) => void;
}

export class TerminalLineDiscipline implements StdinReader {
  readonly #hooks: TerminalLineDisciplineHooks;
  #raw = false;
  readonly #ready: Released[] = [];
  /** Slots in `#ready`. */
  #readySlots = 0;
  readonly #readers: Reader[] = [];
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
  /** The input end's slot, held until a reader takes its EOF. */
  #endSlot = 0;
  #aborted: Error | null = null;
  readonly #encoder = new TextEncoder();
  readonly #decoder = new TextDecoder();

  /**
   * `typedAhead`: input typed before this run that the prompt left (bash after readline):
   * n_tty at the ICANON-on switch makes pending input one line, unechoed (echoed when typed).
   */
  constructor(hooks: TerminalLineDisciplineHooks, typedAhead?: Uint8Array) {
    this.#hooks = hooks;
    if (typedAhead === undefined || typedAhead.length === 0) return;
    this.#raw = true;
    this.#release(typedAhead.slice(), false);
    this.setRaw(false);
  }

  get raw(): boolean {
    return this.#raw;
  }

  /** Slots held for the program: released and unread, the canonical line, the input end. */
  get unread(): number {
    return this.#readySlots + this.#line.length + this.#endSlot;
  }

  /**
   * `tty.ReadStream#setRawMode`. Leaving canonical mode releases the pending
   * line. n_tty_set_termios on an ICANON change clears the line marks: unread
   * input is one run of bytes, an EOF mark its NUL (`__DISABLED_CHAR`); back in
   * canonical mode that run is one line, a trailing NUL dropped by the read.
   */
  setRaw(raw: boolean): void {
    if (raw === this.#raw) return;
    this.#raw = raw;
    this.#lnext = false;
    if (raw && this.#line.length > 0) this.#ready.push({ bytes: this.#takeLine(), eof: false });
    if (this.#ready.length === 0) return;
    const run = concat(
      this.#ready.map(({ bytes, eof }) => (eof ? concat([bytes, NUL_BYTE]) : bytes)),
    );
    const eof = !raw && run[run.length - 1] === 0;
    this.#ready.splice(0, this.#ready.length, { bytes: eof ? run.subarray(0, -1) : run, eof });
    this.#readySlots = run.length;
    this.#serve();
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
   * While {@link unread} is past {@link INPUT_BOUND} the writer waits, as on a
   * full pty; acks stay in write order. `false` once input is closed.
   */
  write(data: Uint8Array, ack: (error?: Error) => void): boolean {
    if (this.#ended || this.#aborted) return false;
    if (this.#raw) {
      if (data.length > 0) this.#release(new Uint8Array(data), false);
    } else {
      for (const byte of data) {
        // n_tty overflow: a full canonical line keeps taking bytes over its last one.
        if (this.#line.length >= N_TTY_BUF_SIZE) this.#line.pop();
        this.#receive(byte);
        if (this.#aborted) {
          ack(this.#aborted); // its own INTR ended the input
          return true;
        }
      }
      this.#flushEcho();
    }
    this.#waitingAcks.push(ack);
    this.#settle();
    return true;
  }

  /**
   * Explicit input end, through the same account: the pending line is released
   * as a `^D` would, then readers drain and see EOF forever.
   */
  end(ack: (error?: Error) => void): void {
    if (this.#aborted) {
      ack(this.#aborted);
      return;
    }
    if (!this.#ended) {
      if (this.#line.length > 0) this.#release(this.#takeLine(), false);
      this.#endSlot = 1;
    }
    this.#ended = true;
    this.#waitingAcks.push(ack);
    this.#settle();
    this.#serve();
  }

  /**
   * Run end: what no reader took, as the next prompt reads it — n_tty's run at readline's
   * ICANON-off switch (released lines, an EOF mark as NUL, the pending line; raw bytes as typed).
   * Held writes are acked: their bytes are handed on.
   */
  takeUnread(): Uint8Array {
    const parts = this.#ready.map(({ bytes, eof }) => (eof ? concat([bytes, NUL_BYTE]) : bytes));
    if (this.#line.length > 0) parts.push(this.#takeLine());
    this.#ready.length = 0;
    this.#readySlots = 0;
    this.#lnext = false;
    this.#settle();
    return parts.length === 0 ? new Uint8Array(0) : concat(parts).slice();
  }

  abort(error: Error): void {
    if (this.#aborted) return;
    this.#aborted = error;
    this.#ended = true;
    this.#ready.length = 0;
    this.#readySlots = 0;
    this.#line = [];
    this.#lnext = false;
    this.#endSlot = 0;
    for (const ack of this.#waitingAcks.splice(0)) ack(error);
    for (const reader of this.#readers.splice(0)) reader.deliver(null);
  }

  /** Acks in write order while the account is within the bound (a re-entrant write queues behind). */
  #settle(): void {
    while (this.#waitingAcks.length > 0 && this.unread <= INPUT_BOUND) {
      this.#waitingAcks.shift()?.();
    }
  }

  /**
   * An aborted `signal` withdraws the read: no input goes to a reader that left.
   * `length`: the reader's buffer (n_tty copies at most that; the rest stays for the next read).
   */
  read(signal?: AbortSignal, length = READ_SIZE): Promise<Uint8Array | null> {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve(null);
      const reader = {
        limit: Math.max(1, Math.min(length, READ_SIZE)),
        deliver: (chunk: Uint8Array | null): void => {
          signal?.removeEventListener('abort', withdraw);
          resolve(chunk);
        },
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

  /** A line its reader found and left (a poll): the next read's, as n_tty keeps it. */
  giveBack(bytes: Uint8Array): void {
    this.#ready.unshift({ bytes, eof: false });
    this.#readySlots += bytes.length;
    this.#serve();
  }

  #serve(): void {
    while (this.#readers.length > 0) {
      const reader = this.#readers[0] as Reader;
      let chunk: Uint8Array | null;
      if (this.#ready.length > 0) chunk = this.#take(reader.limit);
      else if (this.#ended) {
        chunk = null;
        if (this.#endSlot > 0) {
          this.#endSlot = 0;
          this.#settle();
        }
      } else return;
      this.#readers.shift();
      reader.deliver(chunk);
    }
  }

  /**
   * A canonical read takes one line (an empty `^D` line reads as EOF); a
   * non-canonical read takes what is ready. Either takes at most `limit` bytes.
   */
  #take(limit: number): Uint8Array | null {
    if (!this.#raw) {
      const { bytes, eof } = this.#ready[0] as Released;
      if (bytes.length > limit) {
        this.#ready[0] = { bytes: bytes.subarray(limit), eof };
        this.#taken(limit);
        return bytes.subarray(0, limit);
      }
      this.#ready.shift();
      this.#taken(bytes.length + (eof ? 1 : 0));
      return eof && bytes.length === 0 ? null : bytes;
    }
    const parts: Uint8Array[] = [];
    let length = 0;
    while (this.#ready.length > 0 && length < limit) {
      const { bytes } = this.#ready.shift() as Released;
      const room = limit - length;
      if (bytes.length > room) this.#ready.unshift({ bytes: bytes.subarray(room), eof: false });
      const part = bytes.subarray(0, room);
      parts.push(part);
      length += part.length;
    }
    this.#taken(length);
    return concat(parts);
  }

  #taken(slots: number): void {
    this.#readySlots -= slots;
    this.#settle();
  }

  #release(bytes: Uint8Array, eof: boolean): void {
    this.#ready.push({ bytes, eof });
    this.#readySlots += bytes.length + (eof ? 1 : 0);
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
        this.#flushEcho();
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
        this.#release(this.#takeLine(), false);
        return;
      case EOF:
        // n_tty stores an EOF mark after the line (one slot); a canonical read skips it.
        this.#release(this.#takeLine(), true);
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
    this.#settle();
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
