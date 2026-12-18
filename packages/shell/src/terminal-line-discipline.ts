/**
 * One terminal's line discipline (ADR-0619): Linux n_tty with a PTY's default
 * termios (ICANON ECHO ECHOE ECHOK ECHOCTL ECHOKE ISIG IEXTEN ICRNL IUTF8) when
 * cooked, libuv's raw mode (all of them off) when raw. It owns the terminal's
 * input queue; readers take bytes through {@link StdinReader.read}.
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
/** n_tty: a canonical line keeps 4095 bytes plus its terminator. */
const MAX_CANON = 4095;
/** Raw input a pty master accepts unread before its writer waits (tty flip buffers). */
const RAW_BOUND = 65_536;

const UNSUPPORTED: Readonly<Record<number, string>> = {
  [QUIT]: '^\\ (SIGQUIT)',
  [SUSP]: '^Z (job control)',
  [STOP]: '^S (output flow control)',
};

interface LineChar {
  readonly bytes: readonly number[];
  /** Columns its echo advanced; erase walks back exactly these. */
  readonly width: number;
  readonly tab: boolean;
  readonly word: boolean;
}

function utf8Length(lead: number): number {
  if (lead >= 0xf0 && lead <= 0xf4) return 4;
  if (lead >= 0xe0) return 3;
  if (lead >= 0xc2) return 2;
  return 1;
}

export class TerminalLineDiscipline implements StdinReader {
  readonly #hooks: TerminalLineDisciplineHooks;
  #raw = false;
  /** Bytes ready for readers; `null` is a cooked EOF (one empty read). */
  readonly #ready: Array<Uint8Array | null> = [];
  #readyBytes = 0;
  readonly #readers: Array<(chunk: Uint8Array | null) => void> = [];
  readonly #waitingAcks: Array<(error?: Error) => void> = [];
  #line: LineChar[] = [];
  #lineBytes = 0;
  #pending: number[] = [];
  #literal = false;
  #column = 0;
  #ended = false;
  #aborted: Error | null = null;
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
    if (raw && this.#line.length > 0) this.#release(this.#takeLine());
    this.#pending = [];
    this.#literal = false;
  }

  /** Terminal output passed through, for the echo column (OPOST/ONLCR). */
  noteOutput(text: string): void {
    for (const ch of text) {
      if (ch === '\n' || ch === '\r') this.#column = 0;
      else if (ch === '\b') this.#column = Math.max(0, this.#column - 1);
      else if (ch === '\t') this.#column = (this.#column | 7) + 1;
      else if (ch >= ' ') this.#column += 1;
    }
  }

  /**
   * Keys from the terminal, acked once accepted, not once read: a pty master
   * write returns before the reader reads (ADR-0619 evidence write-ack.txt).
   * `false` once input is closed.
   */
  write(data: Uint8Array, ack: (error?: Error) => void): boolean {
    if (this.#ended || this.#aborted) return false;
    if (this.#raw) this.#release(new Uint8Array(data));
    else for (const byte of data) this.#cooked(byte);
    if (this.#raw && this.#readyBytes > RAW_BOUND) this.#waitingAcks.push(ack);
    else ack();
    return true;
  }

  /** Explicit input end (hangup), accepted at once: readers drain, then see EOF forever. */
  end(ack: (error?: Error) => void): void {
    if (this.#aborted) {
      ack(this.#aborted);
      return;
    }
    this.#ended = true;
    ack();
    this.#serve();
  }

  abort(error: Error): void {
    if (this.#aborted) return;
    this.#aborted = error;
    this.#ended = true;
    this.#ready.length = 0;
    this.#readyBytes = 0;
    for (const ack of this.#waitingAcks.splice(0)) ack(error);
    for (const reader of this.#readers.splice(0)) reader(null);
  }

  read(): Promise<Uint8Array | null> {
    return new Promise((resolve) => {
      this.#readers.push(resolve);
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
    if (first === null) return null;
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
    this.#readyBytes -= chunk.length;
    if (this.#readyBytes <= RAW_BOUND) for (const ack of this.#waitingAcks.splice(0)) ack();
    return chunk;
  }

  #release(chunk: Uint8Array | null): void {
    this.#ready.push(chunk);
    if (chunk) this.#readyBytes += chunk.length;
    this.#serve();
  }

  #takeLine(): Uint8Array {
    const bytes = this.#line.flatMap((char) => char.bytes);
    this.#line = [];
    this.#lineBytes = 0;
    return Uint8Array.from(bytes);
  }

  #echo(text: string): void {
    this.noteOutput(text);
    this.#hooks.echo(text);
  }

  #cooked(input: number): void {
    if (this.#pending.length > 0) {
      if ((input & 0xc0) === 0x80) {
        this.#pending.push(input);
        if (this.#pending.length === utf8Length(this.#pending[0] as number)) {
          const bytes = this.#pending;
          this.#pending = [];
          this.#insert(bytes);
        }
        return;
      }
      const bytes = this.#pending;
      this.#pending = [];
      this.#insert(bytes);
    }
    if (this.#literal) {
      this.#literal = false;
      this.#echo('\b');
      this.#insert([input]);
      return;
    }
    const byte = input === CR ? NL : input; // ICRNL
    switch (byte) {
      case INTR:
        this.#signal('^C');
        this.#hooks.interrupt();
        return;
      case QUIT:
      case SUSP:
      case STOP:
        // No signal is sent, so typed input is kept.
        if (byte !== STOP) this.#echo(byte === QUIT ? '^\\' : '^Z');
        this.#hooks.refuse(`rifty: terminal ${UNSUPPORTED[byte]} is not supported\r\n`);
        return;
      case START:
        return; // IXON: output is never stopped, so START is consumed alone.
      case NL:
        this.#echo('\r\n');
        this.#column = 0;
        this.#line.push({ bytes: [NL], width: 0, tab: false, word: false });
        this.#release(this.#takeLine());
        return;
      case EOF:
        this.#release(this.#line.length > 0 ? this.#takeLine() : null);
        return;
      case ERASE:
        this.#erase(1);
        return;
      case WERASE:
        this.#eraseWord();
        return;
      case KILL:
        this.#erase(this.#line.length);
        return;
      case REPRINT:
        this.#reprint();
        return;
      case LNEXT:
        this.#literal = true;
        this.#echo('^');
        return;
    }
    if (byte >= 0xc2 && byte <= 0xf4) {
      this.#pending = [byte];
      return;
    }
    this.#insert([byte]);
  }

  /** ISIG: echo, then flush pending input (no NOFLSH). */
  #signal(echo: string): void {
    this.#echo(echo);
    this.#line = [];
    this.#lineBytes = 0;
    this.#pending = [];
    this.#ready.length = 0;
    this.#readyBytes = 0;
    for (const ack of this.#waitingAcks.splice(0)) ack();
  }

  #insert(bytes: readonly number[]): void {
    if (this.#lineBytes + bytes.length > MAX_CANON) return;
    const byte = bytes[0] as number;
    const before = this.#column;
    let text: string;
    if (byte === TAB) text = '\t';
    else if (byte < 0x20) text = `^${String.fromCharCode(byte + 0x40)}`;
    else text = this.#decoder.decode(Uint8Array.from(bytes));
    this.#echo(text);
    this.#line.push({
      bytes,
      width: this.#column - before,
      tab: byte === TAB,
      word: byte !== TAB && byte !== 0x20,
    });
    this.#lineBytes += bytes.length;
  }

  #erase(count: number): void {
    for (let i = 0; i < count; i++) {
      const char = this.#line.pop();
      if (!char) return;
      this.#lineBytes -= char.bytes.length;
      this.#echo(char.tab ? '\b'.repeat(char.width) : '\b \b'.repeat(char.width));
    }
  }

  #eraseWord(): void {
    let at = this.#line.length;
    while (at > 0 && !this.#line[at - 1]?.word) at--;
    while (at > 0 && this.#line[at - 1]?.word) at--;
    this.#erase(this.#line.length - at);
  }

  #reprint(): void {
    const line = this.#line;
    this.#echo('^R\r\n');
    this.#line = [];
    this.#lineBytes = 0;
    for (const char of line) this.#insert(char.bytes);
  }
}
