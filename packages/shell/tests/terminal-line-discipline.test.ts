/**
 * Expected bytes are Linux Node 24.16.0 under a PTY (ADR-0619 evidence:
 * rifty-npm-pnpm-research/terminal-tty/{raw,cooked,cooked-controls}.txt).
 */
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { TerminalLineDiscipline } from '../src/terminal-line-discipline.ts';

function tty() {
  const log = { echo: '', interrupts: 0, refused: [] as string[] };
  const discipline = new TerminalLineDiscipline({
    echo: (text) => {
      log.echo += text;
    },
    interrupt: () => {
      log.interrupts++;
    },
    refuse: (message) => {
      log.refused.push(message);
    },
  });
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
    const d = new TerminalLineDiscipline({ echo: () => {}, interrupt: () => {}, refuse: () => {} });
    const bytes = new TextEncoder().encode('中\r');
    for (const byte of bytes) d.write(Uint8Array.of(byte), () => {});
    expect(Buffer.from((await d.read()) as Uint8Array).toString('hex')).toBe('e4b8ad0a');
  });

  it('INTR echoes ^C, flushes typed input and interrupts', async () => {
    const t = tty();
    t.type('done\r', 'abc', '\x03', 'z\r');
    expect(t.log.echo).toBe('done\r\nabc^Cz\r\n');
    expect(t.log.interrupts).toBe(1);
    expect(await t.reads(1)).toEqual(['7a0a']);
  });

  it('reprints on ^R and takes the next byte literally after ^V', async () => {
    const t = tty();
    t.type('a', '\x12', 'b', '\x16', '\x03', '\r');
    expect(t.log.echo).toBe('a^R\r\nab^\b^C\r\n');
    expect(t.log.interrupts).toBe(0);
    expect(await t.reads(1)).toEqual(['6162030a']);
  });

  it('consumes ^Q, refuses ^Z, ^\\ and ^S loudly', async () => {
    const t = tty();
    t.type('a\x11b\r', 'x\x1a', 'y\x1c', '\x13');
    expect(t.log.echo).toBe('ab\r\nx^Zy^\\');
    expect(t.log.refused).toEqual([
      'rifty: terminal ^Z (job control) is not supported\r\n',
      'rifty: terminal ^\\ (SIGQUIT) is not supported\r\n',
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
    expect(t.log).toEqual({ echo: '', interrupts: 0, refused: [] });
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
      interrupt: () => {},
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
