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
  'head -n 2',
  'tail -n 1',
  'cat | wc -l',
  'while read x; do :; done',
  'read x',
  '(cat)',
  '{ cat; }',
  'x=$(cat)',
  'x=$(</dev/stdin)',
  'cat && echo y || echo n',
  'xargs echo',
  'sh -c "cat; echo in"',
  'timeout 9 cat',
  'timeout 9 wc -l',
  'timeout 9 xargs echo',
  'timeout 9 sh -c "cat; echo in"',
  'timeout 9 timeout 8 cat',
  'env timeout 0 cat',
  'git init -q; git commit -F -',
  'git init -q; git apply -',
];

afterEach(() => vi.restoreAllMocks());

it('sed stopped while loading never opens the missing input', async () => {
  const { run, stop, out } = typed('sed -n 1p missing');
  stop();
  expect(await run).toMatchObject({ exitCode: 130, stdout: '', stderr: '' });
  expect(out).toEqual([]);
});

describe('a command waiting for input', () => {
  it('sed 1q returns with the terminal still open and skips the next file', async () => {
    const { run, keys, stop } = typed("sed '1q' - missing");
    try {
      keys('first\n');
      await expect(run).resolves.toMatchObject({ exitCode: 0, stdout: 'first\n', stderr: '' });
    } finally {
      stop();
    }
  });

  it('sed 1q takes a line typed before it started', async () => {
    const { run, keys, stop } = typed('sleep 0.05; sed 1q');
    try {
      keys('first\n');
      await expect(run).resolves.toMatchObject({ exitCode: 0, stdout: 'first\n', stderr: '' });
    } finally {
      stop();
    }
  });

  it('sed joins a split UTF-8 character before matching and quits before a later $ address', async () => {
    const { run, terminal, stop } = typed("sed -n '/π/p;1q;$p'");
    try {
      terminal.setRaw(true);
      const bytes = encoder.encode('π\n');
      terminal.write(bytes.subarray(0, 1), () => {});
      await vi.waitFor(() => expect(terminal.unread).toBe(0));
      terminal.write(bytes.subarray(1), () => {});
      await expect(run).resolves.toMatchObject({ exitCode: 0, stdout: 'π\n', stderr: '' });
    } finally {
      stop();
    }
  });

  it.each(LINES.flatMap((line) => ['Ctrl-C', 'Stop'].map((how) => [how, line] as const)))(
    '%s ends the line: %s',
    async (how, line) => {
      const { run, keys, stop, out, terminal } = typed(`${line}; echo after`);
      keys(line === 'read x' ? 'cd' : 'ab\ncd');
      await vi.waitFor(() => expect(terminal.unread).toBe(2)); // `ab` is read, `cd` a line begun
      await tick();
      const shown = out.splice(0).join('');
      // What is typed next is the next command's, right behind the key too.
      if (how === 'Stop') stop();
      keys(how === 'Stop' ? 'next\n' : '\x03next\n');
      expect(await run).toMatchObject({ exitCode: 130, exit: { code: null, signal: 'SIGINT' } });
      expect([shown, out]).toEqual([line === 'cat' || line === 'cat -' ? 'ab\n' : shown, []]);
      expect(decoder.decode(terminal.takeUnread())).toBe(how === 'Stop' ? 'cdnext\n' : 'next\n');
    },
  );

  it.each([
    ['cat', 'ab\ncd\nafter\n'],
    ['wc -l', '2\nafter\n'],
    ['x=$(</dev/stdin); echo "$x"', 'ab\ncd\nafter\n'],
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

  it.each(['cat', 'wc -l', 'cat > f', 'echo "$(</dev/stdin)"', 'echo x > "f$(</dev/stdin)"'])(
    'a line entered as Ctrl-C comes is dropped: %s',
    async (line) => {
      const sh = shell();
      const { run, keys, out } = typed(`${line}; echo after`, sh);
      await tick();
      keys('ab\n\x03');
      expect(await run).toMatchObject({ exitCode: 130 });
      expect(out).toEqual([]);
      expect((await sh.run('cat f; ls')).stdout).toBe(line === 'cat > f' ? 'f\n' : '');
    },
  );

  it("an error of the command's own after Ctrl-C is still said", async () => {
    const sh = shell();
    sh.registerCommand('save', async (_args, ctx) => {
      await ctx.stdin!.read().catch(() => {});
      throw new Error('disk full');
    });
    const { run, keys, out } = typed('save', sh);
    await tick();
    keys('\x03');
    await run;
    expect(out).toEqual(['save: disk full\n']);
  });

  it('keeps the length of a read, and what a poll finds', async () => {
    const sh = shell();
    const got: unknown[] = [];
    sh.registerCommand('two', async (_args, ctx) => {
      got.push(decoder.decode((await ctx.stdin!.read(undefined, 2)) ?? undefined));
      got.push(await ctx.stdin!.ready!());
      return 0;
    });
    const { run, keys } = typed('two', sh);
    keys('abc\n');
    await run;
    expect(got).toEqual(['ab', 'data']);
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
