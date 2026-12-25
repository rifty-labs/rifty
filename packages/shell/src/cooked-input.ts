export type CookedAnswer =
  /** Bytes for the screen. */
  | { readonly kind: 'echo'; readonly bytes: Uint8Array }
  /** Input for the program. `ended`: `^D` gave it (no bytes: the program reads end of input). */
  | { readonly kind: 'input'; readonly bytes: Uint8Array; readonly ended: boolean }
  /** A key that sends a signal. `echo`: bytes for the screen, shown before the signal is sent. */
  | { readonly kind: 'signal'; readonly key: number; readonly echo: Uint8Array }
  /** A key this product refuses with a message. */
  | { readonly kind: 'refused'; readonly key: number };

const MAX_PENDING = 4096;
const TAB_STOP = 8;

const BACKSPACE = 0x08;
const TAB = 0x09;
const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;

const isControl = (byte: number): boolean => byte < 0x20 || byte === 0x7f;
const isContinuation = (byte: number): boolean => byte >= 0x80 && byte < 0xc0;
const isAny = (): boolean => true;

/** `first`: a character's first byte. */
const isWord = (first: number): boolean =>
  first >= 0xc0
    ? first !== 0xd7 && first !== 0xf7
    : (first >= 0x30 && first <= 0x39) ||
      (first >= 0x41 && first <= 0x5a) ||
      (first >= 0x61 && first <= 0x7a) ||
      first === 0x5f;
const isNotWord = (first: number): boolean => !isWord(first);

/** The screen column after `byte` is shown at `column`. */
function columnAfter(column: number, byte: number): number {
  if (byte === CR || byte === LF) return 0;
  if (byte === TAB) return column - (column % TAB_STOP) + TAB_STOP;
  if (byte === BACKSPACE) return Math.max(0, column - 1);
  return isControl(byte) || isContinuation(byte) ? column : column + 1;
}

export class CookedInput {
  readonly #line = new Uint8Array(MAX_PENDING);
  #length = 0;
  /** The next key is quoted by `^V`. */
  #quoting = false;
  /** Screen column where the pending bytes begin. */
  #start = 0;
  #column = 0;
  /** Shown by this write, not handed out yet. */
  #shown: number[] = [];
  /** The column without `#shown`. */
  #handedColumn = 0;

  /** One write of typed bytes. Lazy: later keys wait until the next answer is asked for. */
  *type(keys: Uint8Array): Iterable<CookedAnswer> {
    for (const key of keys) {
      if (this.#length === MAX_PENDING) this.#length--;
      if (this.#quoting) {
        this.#quoting = false;
        this.#add(key);
        continue;
      }
      switch (key) {
        case CR:
        case LF:
          this.#line[this.#length++] = LF;
          this.#show(CR, LF);
          yield { kind: 'input', bytes: this.take(), ended: false };
          break;
        case 0x04: // ^D
          yield { kind: 'input', bytes: this.take(), ended: true };
          break;
        case 0x7f: // DEL
          this.#removeLast(isAny);
          break;
        case 0x17: // ^W
          while (this.#removeLast(isNotWord));
          while (this.#removeLast(isWord));
          break;
        case 0x15: // ^U
          while (this.#removeLast(isAny));
          break;
        case 0x12: // ^R
          this.#showTyped(key);
          this.#show(CR, LF);
          for (const byte of this.#line.subarray(0, this.#length)) this.#showTyped(byte);
          break;
        case 0x16: // ^V
          this.#quoting = true;
          this.#show(0x5e, BACKSPACE);
          break;
        case 0x11: // ^Q
          break;
        case 0x03: // ^C
        case 0x1c: // ^\
          this.take();
          this.#shown = [];
          this.#column = this.#handedColumn;
          this.#showTyped(key);
          yield { kind: 'signal', key, echo: this.#handOut() };
          break;
        case 0x1a: // ^Z
        case 0x13: // ^S
          if (key !== 0x13) this.#showTyped(key);
          if (this.#shown.length > 0) yield { kind: 'echo', bytes: this.#handOut() };
          yield { kind: 'refused', key };
          break;
        default:
          this.#add(key);
      }
    }
    if (this.#shown.length > 0) yield { kind: 'echo', bytes: this.#handOut() };
  }

  /** The program printed `bytes`, as it wrote them. */
  printed(bytes: Uint8Array): void {
    for (const byte of bytes) {
      this.#move(byte);
      this.#handedColumn = columnAfter(this.#handedColumn, byte);
    }
  }

  /** Typed bytes not given to the program yet; a given answer's bytes are not among them. */
  get pending(): number {
    return this.#length;
  }

  /** Takes the pending bytes away, nothing shown; a waiting `^V` is forgotten too. */
  take(): Uint8Array {
    const bytes = this.#line.slice(0, this.#length);
    this.#length = 0;
    this.#quoting = false;
    return bytes;
  }

  #add(byte: number): void {
    if (this.#length === 0) this.#start = this.#column;
    this.#line[this.#length++] = byte;
    this.#showTyped(byte);
  }

  /** Removes the last character if there is one and its first byte passes `test`. */
  #removeLast(test: (first: number) => boolean): boolean {
    let at = this.#length - 1;
    while (at >= 0 && isContinuation(this.#line[at] as number)) at--;
    if (at < 0) return false;
    const first = this.#line[at] as number;
    if (!test(first)) return false;
    this.#length = at;
    if (first === TAB) {
      for (let left = this.#tabWidth(); left > 0; left--) this.#show(BACKSPACE);
    } else {
      this.#show(BACKSPACE, SPACE, BACKSPACE);
      if (isControl(first)) this.#show(BACKSPACE, SPACE, BACKSPACE);
    }
    return true;
  }

  /** Columns a tab takes right after the pending bytes. */
  #tabWidth(): number {
    const line = this.#line.subarray(0, this.#length);
    const tab = line.lastIndexOf(TAB);
    let column = tab < 0 ? this.#start : 0;
    for (const byte of line.subarray(tab + 1)) {
      if (isControl(byte)) column += 2;
      else if (!isContinuation(byte)) column++;
    }
    return TAB_STOP - (column % TAB_STOP);
  }

  #showTyped(byte: number): void {
    if (isControl(byte) && byte !== TAB) this.#show(0x5e, byte ^ 0x40);
    else this.#show(byte);
  }

  #show(...bytes: number[]): void {
    for (const byte of bytes) {
      this.#shown.push(byte);
      this.#move(byte);
    }
  }

  #move(byte: number): void {
    if (byte === CR || byte === LF) this.#start = 0;
    this.#column = columnAfter(this.#column, byte);
  }

  #handOut(): Uint8Array {
    const bytes = Uint8Array.from(this.#shown);
    this.#shown = [];
    this.#handedColumn = this.#column;
    return bytes;
  }
}
