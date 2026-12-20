import { describe, expect, it } from 'vitest';
import { typedKeys } from './typeahead.ts';

// bash 5 under a Linux PTY: rifty-npm-pnpm-research/terminal-tty/typeahead/readings.txt.
describe('typedKeys', () => {
  it('splits handed input into the keys a terminal delivers', () => {
    expect(typedKeys('echo ONE\necho TW')).toEqual(['echo', ' ', 'ONE', '\n', 'echo', ' ', 'TW']);
    expect(typedKeys('\x1b[A\x1b[1;5D\x1bOH\x1bb\x1b\x7f\t\x7f')).toEqual([
      '\x1b[A',
      '\x1b[1;5D',
      '\x1bOH',
      '\x1bb',
      '\x1b\x7f',
      '\t',
      '\x7f',
    ]);
    expect(typedKeys('é€x\r')).toEqual(['é€x', '\r']);
  });

  it('keeps NUL (an EOF mark, nul-cooked) and ETX (data typed raw, raw-^C-left) as single keys', () => {
    expect(typedKeys('echo X\0')).toEqual(['echo', ' ', 'X', '\0']);
    expect(typedKeys('echo A\x03echo B\r')).toEqual([
      'echo',
      ' ',
      'A',
      '\x03',
      'echo',
      ' ',
      'B',
      '\r',
    ]);
  });
});
