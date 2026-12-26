import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { TerminalEditState } from './terminal.ts';

let Terminal: typeof import('./terminal.ts').RiftyTerminal;

beforeAll(async () => {
  vi.stubGlobal('self', globalThis); // xterm addons read self on import
  Terminal = (await import('./terminal.ts')).RiftyTerminal;
});
afterAll(() => vi.unstubAllGlobals());

const token = 'a'.repeat(256);
const line = `echo ${token}`;

it.each([
  ['Ctrl+W', '\x17', line.length, 'echo ', 5],
  ['Alt+B', '\x1bb', line.length, line, 5],
  ['Alt+F', '\x1bf', 5, line, line.length],
  ['Alt+D', '\x1bd', 5, 'echo ', 5],
] as const)(
  '%s bounds code-point reads on a wrapped word',
  async (_, key, start, output, cursor) => {
    const states: TerminalEditState[] = [];
    const term = new Terminal({ onInput() {}, onEditStateChange: (state) => states.push(state) });
    term.writePrompt();
    term.replaceLine(line, start);

    // Count real segmentation and layout work during synchronous dispatch, independent of CPU speed.
    let reads = 0;
    const { codePointAt } = String.prototype;
    String.prototype.codePointAt = function (at) {
      reads++;
      return codePointAt.call(this, at);
    };
    let edit: Promise<void>;
    try {
      edit = term.handleInput(key);
    } finally {
      String.prototype.codePointAt = codePointAt;
    }
    await edit;
    expect(states.at(-1)).toEqual({ line: output, cursor });
    const settled = await term.snapshotBufferSettled();
    expect(settled).toContain(output);
    if (output !== line) {
      expect(settled).not.toContain(token);
      await term.handleInput('\x19');
      expect(states.at(-1)).toEqual({ line, cursor: line.length });
      expect(await term.snapshotBufferSettled()).toContain(line);
    }
    term.dispose();
    expect(reads).toBeLessThan(50 * line.length);
  },
);

it.each([
  ['\x1bb', 'ab-界e\u0301_3  ', 10, 'ab-界e\u0301_3  ', 3],
  ['\x1bf', '  界e\u0301_3-ab', 0, '  界e\u0301_3-ab', 7],
  ['\x1bf', ' 👩‍💻-abc xyz', 0, ' 👩‍💻-abc xyz', 10],
  ['\x17', 'ab-界e\u0301_3  xyz', 10, 'xyz', 0],
  ['\x1bd', 'x  ab-界e\u0301_3 xyz', 1, 'x xyz', 1],
  // Inside a grapheme, left skips it and right includes it. Kills slice at the exact cursor.
  ['\x1bb', 'a e\u0301-x', 3, 'a e\u0301-x', 0],
  ['\x1bf', 'a e\u0301-x', 3, 'a e\u0301-x', 4],
  ['\x17', 'a e\u0301-x', 3, '\u0301-x', 0],
  ['\x1bd', 'a e\u0301-x', 3, 'a e', 3],
  ['\x1bb', '👩‍💻x', 2, '👩‍💻x', 0],
  ['\x17', '👩‍💻x', 2, '👩‍💻x', 2],
] as const)('word edit %j on %j at %i', async (key, input, start, output, cursor) => {
  const states: TerminalEditState[] = [];
  const term = new Terminal({ onInput() {}, onEditStateChange: (state) => states.push(state) });
  term.replaceLine(input, start);
  await term.handleInput(key);
  expect(states.at(-1)).toEqual({ line: output, cursor });
  term.dispose();
});
