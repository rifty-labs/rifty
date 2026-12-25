/**
 * Expected bytes are Linux Node 24.16.0 under a PTY (ADR-0619 evidence:
 * rifty-npm-pnpm-research/terminal-tty/{raw,cooked,cooked-controls}.txt).
 */
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { TerminalLineDiscipline } from '../src/terminal-line-discipline.ts';

function tty(typedAhead?: string) {
  const log = { echo: '', signals: [] as string[], refused: [] as string[] };
  const discipline = new TerminalLineDiscipline(
    {
      echo: (text) => {
        log.echo += text;
      },
      signal: (signal) => {
        log.signals.push(signal);
      },
      refuse: (message) => {
        log.refused.push(message);
      },
    },
    typedAhead === undefined ? undefined : new TextEncoder().encode(typedAhead),
  );
  const type = (...keys: string[]) => {
    for (const key of keys) discipline.write(new TextEncoder().encode(key), () => {});
  };
  const reads = async (count: number) => {
    const out: (string | null)[] = [];
    for (let i = 0; i < count; i++) {
      const chunk = await discipline.read();
      out.push(chunk === null ? null : Buffer.from(chunk).toString('hex'));
    }
    return out;
  };
  return { discipline, log, type, reads };
}

describe('TerminalLineDiscipline cooked', () => {
  it('says what a read would find: a line, a `^D`, not a line being typed', async () => {
    const t = tty();
    t.type('a');
    expect(t.discipline.ready()).toBe('none');
    t.type('\r', '\x04');
    expect(t.discipline.ready()).toBe('data');
    expect(await t.reads(1)).toEqual(['610a']);
    expect(t.discipline.ready()).toBe('data');
    expect(await t.reads(1)).toEqual([null]);
    expect(t.discipline.ready()).toBe('none');
    t.discipline.end(() => {});
    expect(t.discipline.ready()).toBe('end');
  });
  it('echoes, erases and delivers a line with ICRNL', async () => {
    const t = tty();
    t.type('a', 'b', '\x7f', 'c', '\r');
    expect(t.log.echo).toBe('ab\b \bc\r\n');
    expect(await t.reads(1)).toEqual(['61630a']);
  });

  it('flushes a partial line on ^D and gives EOF on an empty one', async () => {
    const t = tty();
    t.type('xy', '\x04', '\x04');
    expect(t.log.echo).toBe('xy');
    expect(await t.reads(2)).toEqual(['7879', null]);
  });

  it('echoes control characters as ^X and erases both columns', async () => {
    const t = tty();
    t.type('a\x01', '\x7f', '\r');
    expect(t.log.echo).toBe('a^A\b \b\b \b\r\n');
    expect(await t.reads(1)).toEqual(['610a']);
  });

  it('erases whole UTF-8 characters one column each, words and lines', async () => {
    const t = tty();
    t.type('aé中', '\x7f', '\x7f', 'x\r', 'foo bar  ', '\x17', 'z\r', 'abc', '\x15', 'q\r');
    expect(t.log.echo).toBe(
      'aé中\b \b\b \bx\r\nfoo bar  \b \b\b \b\b \b\b \b\b \bz\r\nabc\b \b\b \b\b \bq\r\n',
    );
    // IUTF8 set (`stty iutf8`), as under a UTF-8 terminal emulator.
    expect(await t.reads(3)).toEqual(['61780a', '666f6f207a0a', '710a']);
  });

  it('assembles a UTF-8 character split across writes', async () => {
    const d = new TerminalLineDiscipline({ echo: () => {}, signal: () => {}, refuse: () => {} });
    const bytes = new TextEncoder().encode('中\r');
    for (const byte of bytes) d.write(Uint8Array.of(byte), () => {});
    expect(Buffer.from((await d.read()) as Uint8Array).toString('hex')).toBe('e4b8ad0a');
  });

  it('INTR echoes ^C, flushes typed input and interrupts', async () => {
    const t = tty();
    t.type('done\r', 'abc', '\x03', 'z\r');
    expect(t.log.echo).toBe('done\r\nabc^Cz\r\n');
    expect(t.log.signals).toEqual(['SIGINT']);
    expect(await t.reads(1)).toEqual(['7a0a']);
  });

  it('reprints on ^R and takes the next byte literally after ^V', async () => {
    const t = tty();
    t.type('a', '\x12', 'b', '\x16', '\x03', '\r');
    expect(t.log.echo).toBe('a^R\r\nab^\b^C\r\n');
    expect(t.log.signals).toEqual([]);
    expect(await t.reads(1)).toEqual(['6162030a']);
  });

  it('QUIT echoes ^\\, flushes typed input and sends SIGQUIT', async () => {
    const t = tty();
    t.type('ab', '\x1c', 'c\r');
    expect(t.log.echo).toBe('ab^\\c\r\n');
    expect(t.log.signals).toEqual(['SIGQUIT']);
    expect(await t.reads(1)).toEqual(['630a']);
  });

  it('consumes ^Q, refuses ^Z and ^S loudly', async () => {
    const t = tty();
    t.type('a\x11b\r', 'x\x1a', 'y', '\x13');
    expect(t.log.echo).toBe('ab\r\nx^Zy');
    expect(t.log.refused).toEqual([
      'rifty: terminal ^Z (job control) is not supported\r\n',
      'rifty: terminal ^S (output flow control) is not supported\r\n',
    ]);
    expect(await t.reads(1)).toEqual(['61620a']);
    t.type('\r');
    expect(await t.reads(1)).toEqual(['78790a']);
  });

  it('caps a canonical line at 4095 bytes plus its terminator', async () => {
    const t = tty();
    t.type('x'.repeat(5000), '\r');
    expect((await t.discipline.read())?.length).toBe(4096);
  });
});

describe('TerminalLineDiscipline raw', () => {
  it('passes every byte unechoed, ^C included', async () => {
    const t = tty();
    t.discipline.setRaw(true);
    t.type('a');
    expect(await t.reads(1)).toEqual(['61']);
    t.type('\x03', '\x04', '\r', '\x1b[A');
    expect(await t.reads(1)).toEqual(['03040d1b5b41']);
    expect(t.log).toEqual({ echo: '', signals: [], refused: [] });
  });

  it('releases the pending cooked line when raw mode starts', async () => {
    const t = tty();
    t.type('ab');
    t.discipline.setRaw(true);
    t.type('c');
    expect(await t.reads(1)).toEqual(['616263']);
    t.discipline.setRaw(false);
    t.type('d\r');
    expect(await t.reads(1)).toEqual(['640a']);
  });

  // Node: raw read after unread cooked keys (n_tty EOF mark = NUL; review/codex-r3/more.txt).
  // The e2e differential cannot reach it while the pump reads
  // ahead (backlog terminal/stdin-read-demand).
  it('an unread EOF mark reads as NUL once raw mode starts', async () => {
    for (const [keys, bytes] of [
      [['x', '\x04'], '7800'],
      [['\x04'], '00'],
      [['x', '\r', 'y', '\x04'], '780a7900'],
      [['\x16', '\x04'], '04'],
      [['a', 'b', '\r'], '61620a'],
    ] as const) {
      const t = tty();
      t.type(...keys);
      t.discipline.setRaw(true);
      expect(await t.reads(1)).toEqual([bytes]);
    }
  });

  // Node under a PTY: rifty-npm-pnpm-research/terminal-tty/r5-fix/mode-switch.txt. An ICANON
  // change clears n_tty's line marks; back in canonical mode the pending input is one line
  // ending at its last byte, a trailing NUL (an EOF mark's) dropped.
  it('pending input across an ICANON change reads as one line, a trailing EOF mark dropped', async () => {
    for (const [keys, raw, bytes] of [
      [['x', '\x04'], false, '78'],
      [['\x04'], false, null],
      [['ab\r', 'cd\r'], false, '61620a63640a'],
      [['x\x04', 'yz\r'], false, '7800797a0a'],
      [['abc'], true, '616263'],
      [['ab\rcd'], true, '61620d6364'],
      [['a\x00'], true, '61'],
    ] as const) {
      const t = tty();
      if (raw) t.discipline.setRaw(true);
      t.type(...keys);
      if (!raw) t.discipline.setRaw(true);
      t.discipline.setRaw(false);
      expect(await t.reads(1), keys.join('|')).toEqual([bytes]);
    }
  });

  it('a canonical read of input queued raw takes at most 65 536 bytes (libuv)', async () => {
    const t = tty();
    t.discipline.setRaw(true);
    t.discipline.write(new Uint8Array(131_073).fill(0x61), () => {});
    t.discipline.setRaw(false);
    const lengths = [];
    for (let i = 0; i < 3; i++) lengths.push((await t.discipline.read())?.length);
    expect(lengths).toEqual([65_536, 65_536, 1]);
  });

  it('holds the writer past 64 KiB of unread cooked lines, acks in write order', async () => {
    const t = tty();
    const acked: string[] = [];
    const line = `${'x'.repeat(4000)}\r`;
    for (let i = 0; i < 17; i++)
      t.discipline.write(new TextEncoder().encode(line), () => acked.push(`l${i}`));
    expect(acked).toHaveLength(16);
    t.discipline.write(Uint8Array.of(0x61), () => acked.push('a'));
    expect(acked).toHaveLength(16);
    await t.reads(1);
    expect(acked).toEqual([...Array.from({ length: 17 }, (_, i) => `l${i}`), 'a']);
  });

  it('holds the writer past 65 536 unread raw bytes; a read takes at most 65 536 (libuv)', async () => {
    const t = tty();
    t.discipline.setRaw(true);
    let acked = 0;
    t.discipline.write(new Uint8Array(70_000).fill(0x03), () => acked++);
    expect(acked).toBe(0);
    expect((await t.discipline.read())?.length).toBe(65_536);
    expect(acked).toBe(1);
    expect((await t.discipline.read())?.length).toBe(4_464);
  });
});

// bash 5 under a Linux PTY: rifty-npm-pnpm-research/terminal-tty/typeahead/readings.txt. What no
// reader took at a run's end is readline's input at its ICANON-off switch: one run of bytes.
describe('TerminalLineDiscipline run end (typeahead)', () => {
  const unread = (t: ReturnType<typeof tty>) => Buffer.from(t.discipline.takeUnread()).toString();

  it('hands lines, the pending line and an EOF mark as NUL (prompt-two-lines, x-ctrlD-ahead)', () => {
    const t = tty();
    t.type('echo ONE', '\r', 'echo X', '\x04', 'echo TW');
    expect(unread(t)).toBe('echo ONE\necho X\0echo TW');
    expect(t.discipline.unread).toBe(0);
  });

  it('INTR flushes what was typed before it, not after (prompt-line-then-^C, ^C-then-partial)', () => {
    const t = tty();
    t.type('echo X', '\r', 'echo P', '\x03', 'echo Q');
    expect(unread(t)).toBe('echo Q');
  });

  it('hands raw bytes as typed (raw-exit)', () => {
    const t = tty();
    t.discipline.setRaw(true);
    t.type('echo R\r', '\x03');
    expect(unread(t)).toBe('echo R\r\x03');
  });

  it('a line past 4095 bytes hands 4095 plus its newline (long-line)', () => {
    const t = tty();
    t.type(`echo ${'a'.repeat(5000)}`, '\r');
    expect(unread(t)).toBe(`echo ${'a'.repeat(4090)}\n`);
  });

  it('acks writes held past the bound: their bytes are handed on', () => {
    const t = tty();
    t.discipline.setRaw(true);
    let acked = 0;
    t.discipline.write(new Uint8Array(70_000).fill(0x61), () => acked++);
    expect(acked).toBe(0);
    expect(t.discipline.takeUnread().length).toBe(70_000);
    expect(acked).toBe(1);
  });

  it('typed-ahead input is one unechoed line (two-lines-2nd-read, line-then-partial)', async () => {
    for (const [ahead, bytes] of [
      ['hello\n', '68656c6c6f0a'],
      ['hel', '68656c'],
      ['a\nb\n', '610a620a'],
      ['x\0', '78'],
    ] as const) {
      const t = tty(ahead);
      expect(await t.reads(1), JSON.stringify(ahead)).toEqual([bytes]);
      expect(t.log.echo).toBe('');
      expect(t.discipline.raw).toBe(false);
    }
  });
});

describe('TerminalLineDiscipline input end', () => {
  it('releases an unfinished line before EOF, as ^D does', async () => {
    const t = tty();
    t.type('A€B');
    t.discipline.end(() => {});
    expect(await t.reads(2)).toEqual(['41e282ac42', null]);
  });

  it('drains then reports EOF forever after end; abort fails pending acks', async () => {
    const t = tty();
    t.type('a\r');
    let ended = false;
    t.discipline.end(() => {
      ended = true;
    });
    expect(t.discipline.write(Uint8Array.of(1), () => {})).toBe(false);
    expect(await t.reads(3)).toEqual(['610a', null, null]);
    expect(ended).toBe(true);
    const u = tty();
    u.discipline.setRaw(true);
    const errors: unknown[] = [];
    u.discipline.write(new Uint8Array(70_000), (error) => errors.push(error));
    u.discipline.abort(new Error('gone'));
    expect(errors).toHaveLength(1);
    expect(await u.discipline.read()).toBeNull();
  });
});

describe('TerminalLineDiscipline end, abort and refusal order', () => {
  it('the input end takes a slot: on a full account its ack waits for a read', async () => {
    const t = tty();
    let acked = 0;
    const line = new TextEncoder().encode(`${'x'.repeat(4095)}\r`);
    for (let i = 0; i < 16; i++) t.discipline.write(line, () => acked++);
    expect([acked, t.discipline.unread]).toEqual([16, 65_536]);
    let ended = false;
    t.discipline.end(() => {
      ended = true;
    });
    expect([ended, t.discipline.unread]).toEqual([false, 65_537]);
    await t.reads(1);
    expect(ended).toBe(true);
  });

  it('abort drops the pending line', async () => {
    const t = tty();
    t.type('secret');
    t.discipline.abort(new Error('gone'));
    t.discipline.setRaw(true);
    expect(t.discipline.unread).toBe(0);
    expect(await t.discipline.read()).toBeNull();
  });

  it('a write stops at an abort its own INTR caused, and fails its ack', () => {
    const echoed: string[] = [];
    const gone = new Error('gone');
    const discipline: TerminalLineDiscipline = new TerminalLineDiscipline({
      echo: (text) => echoed.push(text),
      signal: () => discipline.abort(gone),
      refuse: () => {},
    });
    const acks: unknown[] = [];
    discipline.write(new TextEncoder().encode('ab\x03cd'), (error) => acks.push(error));
    expect(echoed).toEqual(['^C']);
    expect(acks).toEqual([gone]);
  });

  it('a write aborted by its echo hook still refuses its ^Z', () => {
    const events: string[] = [];
    const discipline: TerminalLineDiscipline = new TerminalLineDiscipline({
      echo: () => discipline.abort(new Error('gone')),
      signal: () => {},
      refuse: () => events.push('refuse'),
    });
    discipline.write(new TextEncoder().encode('\x1a'), (error) =>
      events.push(`ack:${error?.message}`),
    );
    expect(events).toEqual(['refuse', 'ack:gone']);
  });

  it('a mode switch forgets a pending ^V', () => {
    const t = tty();
    t.type('\x16');
    t.discipline.setRaw(true);
    t.discipline.setRaw(false);
    t.type('\x03');
    expect(t.log.signals).toEqual(['SIGINT']);
  });

  it('a mode switched twice by a refusal leaves the typed line whole', async () => {
    const discipline: TerminalLineDiscipline = new TerminalLineDiscipline({
      echo: () => {},
      signal: () => {},
      refuse: () => discipline.setRaw(true),
    });
    discipline.write(new TextEncoder().encode('\x13a'), () => {});
    discipline.setRaw(false);
    discipline.write(new TextEncoder().encode('b\n'), () => {});
    expect(new TextDecoder().decode((await discipline.read()) ?? undefined)).toBe('ab\n');
  });

  it('refuses ^S after echoing what the same write typed before it', () => {
    const events: string[] = [];
    const discipline = new TerminalLineDiscipline({
      echo: (text) => events.push(`echo:${text}`),
      signal: () => {},
      refuse: () => events.push('refuse'),
    });
    discipline.write(new TextEncoder().encode('ab\x13'), () => {});
    expect(events).toEqual(['echo:ab', 'refuse']);
  });
});

describe('Shell stage terminal input', () => {
  it('reaches only a stage whose stdin is the terminal', async () => {
    const shell = new Shell();
    const seen: string[] = [];
    shell.registerCommand('probe', async (args, ctx) => {
      seen.push(`${args[0]}:${ctx.terminalInput ? 'tty' : 'none'}`);
      return 0;
    });
    const tty = new TerminalLineDiscipline({
      echo: () => {},
      signal: () => {},
      refuse: () => {},
    });
    await shell.run('echo x > /in.txt; probe a | probe b; probe c < /in.txt; probe d > /out.txt', {
      isTTY: true,
      stdin: tty,
      terminalInput: tty,
    });
    expect(seen).toEqual(['a:tty', 'b:none', 'c:none', 'd:tty']);
  });
});
