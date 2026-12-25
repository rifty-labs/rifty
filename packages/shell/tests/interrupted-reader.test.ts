/**
 * A command that waits for the terminal's input, at Ctrl-C and Stop. Expected: bash 5.3 on a PTY,
 * 2026-12-25: `^C`, status 130, the line ends, the command says nothing.
 */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Shell, TerminalLineDiscipline } from '../src/index.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A line typed in a terminal: keys go to its discipline, Ctrl-C with no program ends the line. */
function typed(line: string, sh = shell()) {
  const stop = new AbortController();
  const out: string[] = [];
  const terminal = new TerminalLineDiscipline({
    echo: () => {},
    signal: () => stop.abort(),
    refuse: () => {},
  });
  const run = sh.run(line, {
    stdin: terminal,
    terminalInput: terminal,
    isTTY: true,
    signal: stop.signal,
    awaitAbortSettlement: true,
    onChunk: (chunk) => out.push(chunk),
  });
  const keys = (text: string) => void terminal.write(encoder.encode(text), () => {});
  return { run, keys, stop: () => stop.abort(), out, terminal };
}

const shell = (): Shell =>
  new Shell({ env: { PATH: '/usr/bin:/bin' }, fileSystem: new MemoryFsSync() });

const LINES = [
  'cat',
  'cat -n',
  'cat -',
  'wc -l',
  'grep x',
  'sed s/a/b/p',
  'head -n 1',
  'tail -n 1',
  'cat | wc -l',
  'while read x; do :; done',
  'read x',
  '(cat)',
  '{ cat; }',
  'x=$(cat)',
  'cat && echo y || echo n',
  'xargs echo',
  'sh -c "cat; echo in"',
  'git init -q; git commit -F -',
  'git init -q; git apply -',
];

afterEach(() => vi.restoreAllMocks());

describe('a command waiting for input', () => {
  it.each(LINES.flatMap((line) => ['Ctrl-C', 'Stop'].map((how) => [how, line] as const)))(
    '%s ends the line: %s',
    async (how, line) => {
      const { run, keys, stop, out, terminal } = typed(`${line}; echo after`);
      keys(line === 'read x' ? 'cd' : 'ab\ncd');
      await vi.waitFor(() => expect(terminal.unread).toBe(2)); // `ab` is read, `cd` a line begun
      await tick();
      const shown = out.splice(0).join('');
      if (how === 'Stop') stop();
      else keys('\x03');
      expect(await run).toMatchObject({ exitCode: 130, exit: { code: null, signal: 'SIGINT' } });
      expect([shown, out]).toEqual([line === 'cat' || line === 'cat -' ? 'ab\n' : shown, []]);
      // What is typed next is the next command's.
      keys('next\n');
      expect(decoder.decode((await terminal.read()) ?? undefined)).toContain('next\n');
    },
  );

  it.each([
    ['cat', 'ab\ncd\nafter\n'],
    ['wc -l', '2\nafter\n'],
    ['sh -c "read x; cat"', 'cd\nafter\n'],
  ])('Ctrl-D ends its input alone, and no read leaves a listener: %s', async (line, shown) => {
    const add = vi.spyOn(EventTarget.prototype, 'addEventListener');
    const remove = vi.spyOn(EventTarget.prototype, 'removeEventListener');
    const left = async (keys: readonly string[]) => {
      add.mockClear();
      remove.mockClear();
      const tty = typed(`${line}; echo after`);
      for (const key of keys) {
        tty.keys(key);
        await tick();
      }
      expect(await tty.run).toMatchObject({ exitCode: 0 });
      return [tty.out.join(''), add.mock.calls.length - remove.mock.calls.length] as const;
    };
    const [, listeners] = await left(['\x04', '\x04']);
    expect(await left(['ab\n', 'cd\n', '\x04'])).toEqual([shown, listeners]);
  });

  it('a program that names its own signal reads on past that of the line', async () => {
    const sh = shell();
    const own = new AbortController();
    const read: unknown[] = [];
    sh.registerCommand('node', async (_args, ctx) => {
      read.push(decoder.decode((await ctx.stdin!.read(own.signal, 2)) ?? undefined));
      return 0;
    });
    const { run, stop, keys } = typed('node', sh);
    await tick();
    stop();
    keys('abc\n');
    await run;
    expect(read).toEqual(['ab']);
  });
});
