/** What ends `xargs`: a line that does not fit; status 1. */
export class XargsLineError extends Error {}

export interface Limits {
  /** Bytes of a command line: each word's, and one more for each word. */
  readonly size: number;
  /** Words from the input in one line; 0: any number. */
  readonly count: number;
  /** A line is not run before it has all the words asked for. */
  readonly strict: boolean;
}

/** The input's item; `size`: its bytes. `cut`: it had a zero byte, `text` stood before it. */
export interface Piece {
  readonly text: string;
  readonly size: number;
  readonly cut: boolean;
}

const SINGLE = 'cannot fit single argument within argument list size limit';
const LIST = 'argument list too long';

const encoder = new TextEncoder();
const bytes = (text: string): number => encoder.encode(text).length;

/** The line being filled; it starts with the command. */
export class CommandLine {
  readonly #command: readonly string[];
  readonly #commandSize: number;
  readonly #limits: Limits;
  #words: string[];
  #size: number;

  constructor(command: readonly string[], limits: Limits) {
    this.#command = command;
    this.#commandSize = command.reduce((sum, word) => sum + bytes(word) + 1, 0);
    this.#limits = limits;
    this.#words = [...command];
    this.#size = this.#commandSize;
    if (this.#size > limits.size) throw new XargsLineError(SINGLE);
  }

  /** Of the next line to run, the command included. */
  get words(): readonly string[] {
    return this.#words;
  }

  /** Words from the input among them. */
  get taken(): number {
    return this.#words.length - this.#command.length;
  }

  /** Nothing more goes in: it has `count` words. */
  get full(): boolean {
    return this.#limits.count > 0 && this.taken >= this.#limits.count;
  }

  /** Bytes a word may have to go in. */
  get room(): number {
    return this.#limits.size - this.#size - 1;
  }

  /** Adds an input word of `size` bytes; `false`: no room, the line has to run first. */
  add(word: string, size: number): boolean {
    if (size > this.room) {
      if (this.taken === 0) throw new XargsLineError(SINGLE);
      if (this.#limits.strict) throw new XargsLineError(LIST);
      return false;
    }
    this.#words.push(word);
    this.#size += size + 1;
    return true;
  }

  /** The line has run: back to the command alone. */
  clear(): void {
    this.#words = [...this.#command];
    this.#size = this.#commandSize;
  }
}

/** `-I`: the command with the item in the place of each `mark`. */
export function replaced(
  command: readonly string[],
  mark: string,
  item: Piece,
  size: number,
): string[] {
  let total = 0;
  return command.map((word, index) => {
    const isName = index === 0;
    const parts = isName ? [word] : word.split(mark);
    const length = bytes(parts.join('')) + (parts.length - 1) * item.size;
    if (!isName && (mark === '' || length > size - 2)) throw new XargsLineError('command too long');
    total += length + 1;
    if (total > size) throw new XargsLineError(isName ? SINGLE : LIST);
    // A cut item ends its word, yet `length` has the whole.
    return item.cut && parts.length > 1 ? `${parts[0]}${item.text}` : parts.join(item.text);
  });
}
