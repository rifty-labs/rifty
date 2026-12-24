/** xargs' input as GNU's `read_line` and `read_string` take it apart, chunk by chunk. */

export type Item =
  /** `size`: its bytes; `cut`: those from a NUL on are not in `text`, nor what would follow them. */
  | {
      readonly kind: 'argument';
      readonly text: string;
      readonly size: number;
      readonly cut: boolean;
    }
  /** An input line is over; `counted`: by `-L`. */
  | { readonly kind: 'line'; readonly counted: boolean }
  | { readonly kind: 'nul' }
  /** The `-E` string. */
  | { readonly kind: 'end' }
  | { readonly kind: 'error'; readonly message: string };

export interface Splitting {
  /** `-0`, `-d`: the byte between items; no quotes, no `-E`. */
  readonly delimiter?: number;
  /** `-I`: an item is a line. */
  readonly lines: boolean;
  /** `-E`. */
  readonly end?: string;
}

const [TAB, LF, SPACE, DOUBLE, SINGLE, BACKSLASH] = [9, 10, 32, 34, 39, 92];
const blank = (byte: number): boolean => byte === SPACE || byte === TAB;

export class Items {
  private bytes: number[] = [];
  private state: 'space' | 'word' | 'quote' | 'escape' = 'space';
  private quote = 0;
  private before = 0;
  /** No item of this line yet. */
  private first = true;
  private warned = false;

  constructor(
    private readonly how: Splitting,
    /** The most bytes an item has. */
    public limit: number,
  ) {}

  *read(chunk: Uint8Array): Generator<Item> {
    for (const byte of chunk) {
      if (this.how.delimiter === undefined) yield* this.word(byte);
      else if (byte !== this.how.delimiter) yield* this.keep(byte);
      else {
        yield this.argument();
        yield { kind: 'line', counted: true };
      }
    }
  }

  /** The input is over. */
  *rest(): Generator<Item> {
    if (this.bytes.length === 0) return;
    if (this.state === 'quote') yield this.unmatched();
    if (this.how.delimiter === undefined && this.first && this.ends()) return;
    yield this.argument();
    yield { kind: 'line', counted: false };
  }

  private *word(byte: number): Generator<Item> {
    const { before } = this;
    this.before = byte;
    if (byte === 0 && !this.warned) {
      this.warned = true;
      yield { kind: 'nul' };
    }
    if (this.state === 'space') {
      if (blank(byte) || (byte >= LF && byte <= 13)) return;
      this.state = 'word';
    }
    if (this.state === 'escape') {
      this.state = 'word';
      yield* this.keep(byte);
    } else if (this.state === 'quote') {
      if (byte === LF) yield this.unmatched();
      else if (byte === this.quote) this.state = 'word';
      else yield* this.keep(byte);
    } else if (byte === LF || (blank(byte) && !this.how.lines)) {
      this.state = 'space';
      const { first } = this;
      this.first = byte === LF;
      const ends = this.ends();
      if (!(ends && first)) {
        if (!ends) yield this.argument();
        if (ends || byte === LF) yield { kind: 'line', counted: !blank(before) };
      }
      if (ends) yield { kind: 'end' };
    } else if (byte === BACKSLASH) this.state = 'escape';
    else if (byte === SINGLE || byte === DOUBLE) {
      this.state = 'quote';
      this.quote = byte;
    } else yield* this.keep(byte);
  }

  private *keep(byte: number): Generator<Item> {
    if (this.bytes.length >= this.limit) yield { kind: 'error', message: 'argument line too long' };
    this.bytes.push(byte);
  }

  private get text(): string {
    const nul = this.bytes.indexOf(0);
    const whole = Uint8Array.from(nul < 0 ? this.bytes : this.bytes.slice(0, nul));
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(whole);
  }

  private ends(): boolean {
    return this.how.end !== undefined && this.text === this.how.end;
  }

  private argument(): Item {
    const { bytes, text } = this;
    this.bytes = [];
    return { kind: 'argument', text, size: bytes.length, cut: bytes.includes(0) };
  }

  private unmatched(): Item {
    const quote = this.quote === DOUBLE ? 'double' : 'single';
    const why = 'by default quotes are special to xargs unless you use the -0 option';
    return { kind: 'error', message: `unmatched ${quote} quote; ${why}` };
  }
}
