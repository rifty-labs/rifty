import { enc } from './_shared.ts';
import type { Item } from './_xargs-items.ts';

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

const SINGLE = 'cannot fit single argument within argument list size limit';
const LIST = 'argument list too long';

const bytes = (text: string): number => enc.encode(text).length;

/** The line being filled; it starts with the command. */
export class CommandLine {
  readonly #command: readonly string[];
  readonly #limits: Limits;
  /** Bytes the command leaves to the input. */
  readonly #free: number;
  #input: string[] = [];
  #used = 0;

  constructor(command: readonly string[], limits: Limits) {
    this.#command = command;
    this.#limits = limits;
    this.#free = command.reduce((free, word) => free - bytes(word) - 1, limits.size);
    if (this.#free < 0) throw new XargsLineError(SINGLE);
  }

  /** Words from the input so far. */
  get taken(): number {
    return this.#input.length;
  }

  /** Bytes a word may have to go in. */
  get room(): number {
    return this.#free - this.#used - 1;
  }

  /** Nothing more goes in: it has `count` words. */
  get full(): boolean {
    return this.#limits.count > 0 && this.taken >= this.#limits.count;
  }

  /** Adds an input word of `size` bytes; `false`: no room, the line has to run first. */
  add(word: string, size: number): boolean {
    if (size > this.room) {
      if (this.taken === 0) throw new XargsLineError(SINGLE);
      if (this.#limits.strict) throw new XargsLineError(LIST);
      return false;
    }
    this.#input.push(word);
    this.#used += size + 1;
    return true;
  }

  /** The line to run, the command included; the next one starts. */
  take(): string[] {
    const line = [...this.#command, ...this.#input];
    this.#input = [];
    this.#used = 0;
    return line;
  }
}

/** `-I`: the command with the item in the place of each `mark`. */
export function replaced(
  command: readonly string[],
  mark: string,
  item: Extract<Item, { kind: 'argument' }>,
  size: number,
): string[] {
  let total = 0;
  return command.map((word, index) => {
    const isName = index === 0;
    // An empty mark is in an empty word once, unless the item has no room there.
    const empty = item.size > size - 2 ? [''] : ['', ''];
    const parts = isName ? [word] : word !== '' ? word.split(mark) : mark === '' ? empty : [''];
    const length = bytes(parts.join('')) + (parts.length - 1) * item.size;
    if (!isName && word !== '' && (mark === '' || length > size - 2)) {
      throw new XargsLineError('command too long');
    }
    total += length + 1;
    if (total > size) throw new XargsLineError(isName ? SINGLE : LIST);
    // A cut item ends its word, yet `length` has the whole.
    return item.cut && parts.length > 1 ? `${parts[0]}${item.text}` : parts.join(item.text);
  });
}
