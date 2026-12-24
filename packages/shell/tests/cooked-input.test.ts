/**
 * What a Linux terminal answered: sessions recorded on a PTY (Linux 7.0, default termios + IUTF8),
 * bytes as hex. `type`: one write of keys, with what the screen got and the program read (`null`:
 * end of input); `print`: program output.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CookedInput } from '../src/cooked-input.ts';

type Step =
  | { readonly print: string }
  | { readonly type: string; readonly echo: string; readonly reads: readonly (string | null)[] };
interface Session {
  readonly name: string;
  readonly steps: readonly Step[];
}

const sessions = JSON.parse(
  readFileSync(new URL('./fixtures/cooked-input.pty.json', import.meta.url), 'utf8'),
) as readonly Session[];
const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));
const hex = (data: Uint8Array) => Buffer.from(data).toString('hex');

function typed(input: CookedInput, keys: string) {
  let echo = '';
  const reads: (string | null)[] = [];
  const refused: number[] = [];
  for (const answer of input.type(bytes(keys))) {
    if (answer.kind === 'echo') echo += hex(answer.bytes);
    else if (answer.kind === 'signal') echo += hex(answer.echo);
    else if (answer.kind === 'refused') refused.push(answer.key);
    else reads.push(answer.ended && answer.bytes.length === 0 ? null : hex(answer.bytes));
  }
  return { echo, reads, refused };
}

describe('CookedInput answers as the recorded terminal', () => {
  it.each(sessions)('$name', ({ steps }) => {
    const input = new CookedInput();
    for (const step of steps) {
      if ('print' in step) input.printed(bytes(step.print));
      else expect(typed(input, step.type)).toEqual({ ...step, type: undefined, refused: [] });
    }
  });

  it('a full line: every further key first takes the last byte away', () => {
    const x = (count: number) => '78'.repeat(count);
    const input = new CookedInput();
    expect(typed(input, `${x(5000)}0d`).reads).toEqual([`${x(4095)}0a`]);
    typed(input, x(4096));
    expect(typed(input, '7f').echo).toBe('082008');
    expect(input.pending).toBe(4094);
    // The last byte of 中 (e4 b8 ad), 4097th here, took the place of the one before it.
    typed(input, `15${x(4094)}`);
    expect(typed(input, 'e4b8ad').echo).toBe('e4b8ad');
    expect(typed(input, '0d').reads).toEqual([`${x(4094)}e40a`]);
  });
});
