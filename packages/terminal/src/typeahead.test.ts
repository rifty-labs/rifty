import { describe, expect, it } from 'vitest';
import { TypeaheadQueue, typedKeys } from './typeahead.ts';

const encoder = new TextEncoder();
const keys = (text: string) =>
  typedKeys(encoder.encode(text)).map((key) => new TextDecoder().decode(key));

// bash 5 under a Linux PTY: rifty-npm-pnpm-research/terminal-tty/typeahead/readings.txt.
describe('typedKeys', () => {
  it('splits handed input into the keys a terminal delivers', () => {
    expect(keys('echo ONE\necho TW')).toEqual(['echo', ' ', 'ONE', '\n', 'echo', ' ', 'TW']);
    expect(keys('\x1b[A\x1b[1;5D\x1bOH\x1bb\x1b\x7f\t\x7f')).toEqual([
      '\x1b[A',
      '\x1b[1;5D',
      '\x1bOH',
      '\x1bb',
      '\x1b\x7f',
      '\t',
      '\x7f',
    ]);
    expect(keys('é€x\r')).toEqual(['é€x', '\r']);
  });

  it('keeps a bracketed paste whole: readline inserts it, its CR runs nothing', () => {
    expect(keys('\x1b[200~echo ONE\recho TWO\x1b[201~\r')).toEqual([
      '\x1b[200~echo ONE\recho TWO\x1b[201~',
      '\r',
    ]);
    expect(keys('\x1b[200~cut')).toEqual(['\x1b[200~cut']);
  });

  it('keeps a UTF-8 character after ESC whole (Meta + é)', () => {
    expect(keys('\x1bé\r')).toEqual(['\x1bé', '\r']);
  });

  it('keeps NUL (an EOF mark, nul-cooked) and ETX (data typed raw, raw-^C-left) as single keys', () => {
    expect(keys('echo X\0')).toEqual(['echo', ' ', 'X', '\0']);
    expect(keys('echo A\x03echo B\r')).toEqual(['echo', ' ', 'A', '\x03', 'echo', ' ', 'B', '\r']);
  });
});

describe('TypeaheadQueue', () => {
  it("hands a line's rest byte for byte: bytes no UTF-8 decoder keeps (raw-bytes-rest)", async () => {
    const taken: string[] = [];
    let rest: Uint8Array | undefined;
    const queue: TypeaheadQueue = new TypeaheadQueue(
      async (key) => {
        taken.push(key);
        if (key === '\r') rest = queue.takeRest();
      },
      () => rest === undefined,
    );
    await queue.feed(Uint8Array.of(0x61, 0x0d, 0xff, 0xfe, 0x00, 0x03, 0xc3));
    expect(taken).toEqual(['a', '\r']);
    expect(rest).toEqual(Uint8Array.of(0xff, 0xfe, 0x00, 0x03, 0xc3));
  });
});
