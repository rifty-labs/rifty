/**
 * The discipline's input bound and ack order (ADR-0619): one account, `unread`,
 * holds every slot the program has not read (released input, the EOF mark a `^D`
 * leaves, the canonical line still being typed). A write is acked while the
 * account is within 65 536; acks leave in frame order; INTR acts on receive.
 */
import { describe, expect, it } from 'vitest';
import { TerminalLineDiscipline } from '../src/terminal-line-discipline.ts';

const BOUND = 65_536;
const encode = (text: string) => new TextEncoder().encode(text);
const LINE = encode(`${'x'.repeat(4095)}\n`); // 4096 slots

function discipline() {
  let interrupts = 0;
  const tty = new TerminalLineDiscipline({
    echo: () => {},
    interrupt: () => {
      interrupts++;
    },
    refuse: () => {},
  });
  return { tty, interrupts: () => interrupts };
}

describe('TerminalLineDiscipline input bound', () => {
  it('acks 65 536 slots and holds the 65 537th: a byte on the line being typed', async () => {
    const { tty } = discipline();
    const acked: number[] = [];
    for (let i = 0; i < 16; i++) tty.write(LINE, () => acked.push(i));
    expect([acked.length, tty.unread]).toEqual([16, BOUND]);
    tty.write(encode('z'), () => acked.push(16));
    expect([acked.length, tty.unread]).toEqual([16, BOUND + 1]);
    expect((await tty.read())?.length).toBe(4096);
    expect(acked).toHaveLength(17);
  });

  it('counts the EOF mark a ^D leaves: `ab^D` is 3 slots, an empty ^D 1', () => {
    const { tty } = discipline();
    const acked: number[] = [];
    for (let i = 0; i < 15; i++) tty.write(LINE, () => acked.push(i));
    tty.write(encode(`${'y'.repeat(4092)}\x04`), () => acked.push(15)); // 4093 slots
    tty.write(encode('ab\x04'), () => acked.push(16));
    expect([acked.length, tty.unread]).toEqual([17, BOUND]);
    tty.write(encode('\x04'), () => acked.push(17));
    expect([acked.length, tty.unread]).toEqual([17, BOUND + 1]);
  });

  it('the input end goes through the same account, in frame order', async () => {
    const { tty } = discipline();
    const acked: string[] = [];
    for (let i = 0; i < 16; i++) tty.write(LINE, () => acked.push(`line${i}`));
    tty.write(encode('z'), () => acked.push('z'));
    tty.end(() => acked.push('end'));
    expect(acked).toHaveLength(16);
    expect((await tty.read())?.length).toBe(4096);
    expect(acked.slice(16)).toEqual(['z', 'end']);
  });
});

/** mulberry32: a fixed seed gives the same sequence everywhere. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Reader = 'reads' | 'stalls' | 'never';

/** A frame: printable runs (lines unfinished as often as not) mixed with the keys that move the account. */
function frame(next: () => number): Uint8Array {
  const bytes: number[] = [];
  for (let parts = 1 + Math.floor(next() * 4); parts > 0; parts--) {
    const roll = next();
    if (roll < 0.55) for (let n = Math.floor(next() * 4096); n > 0; n--) bytes.push(0x61);
    else if (roll < 0.7) bytes.push(next() < 0.5 ? 0x0a : 0x0d);
    else if (roll < 0.8)
      bytes.push(0x04); // ^D: EOF mark, with or without a line
    else if (roll < 0.87)
      bytes.push(0x7f); // ERASE
    else if (roll < 0.92)
      bytes.push(0x15); // KILL
    else bytes.push(0x16, 0x61); // ^V a
  }
  return Uint8Array.from(bytes);
}

/** A read that takes what is ready now, or nothing (withdrawn). */
function readNow(tty: TerminalLineDiscipline): Promise<Uint8Array | null> {
  const withdraw = new AbortController();
  const reading = tty.read(withdraw.signal);
  withdraw.abort();
  return reading;
}

/**
 * The writer may send the next frame before the previous ack, as several page
 * writers can. After each step: acks are in frame order, and a write is
 * pending exactly when the discipline's own account is past the bound.
 */
async function run(seed: number, reader: Reader): Promise<void> {
  const next = prng(seed);
  const { tty, interrupts } = discipline();
  const acks: number[] = [];
  let sent = 0;
  const check = (): void => {
    expect(acks).toEqual(Array.from({ length: acks.length }, (_, i) => i));
    expect(sent - acks.length > 0).toBe(tty.unread > BOUND);
  };
  const send = (bytes: Uint8Array): void => {
    const id = sent++;
    tty.write(bytes, () => acks.push(id));
  };
  for (let step = 0; step < 300; step++) {
    const roll = next();
    if (roll < 0.04) {
      const before = interrupts();
      if (tty.raw) tty.setRaw(false);
      send(encode('\x03'));
      // INTR acts on receive, whatever is held; its flush empties the account.
      expect([interrupts(), tty.unread]).toEqual([before + 1, 0]);
    } else if (roll < 0.1) tty.setRaw(!tty.raw);
    else send(frame(next));
    if (reader === 'reads' || (reader === 'stalls' && next() < 0.2)) {
      for (let n = Math.floor(next() * 4); n > 0; n--) await readNow(tty);
    }
    check();
  }
  const end = sent++;
  tty.end(() => acks.push(end));
  check();
  // Draining everything releases every held ack, the end's last.
  while (tty.unread > 0) {
    await tty.read();
    check();
  }
  expect(acks).toHaveLength(sent);
}

describe('TerminalLineDiscipline ack order (property, fixed seeds)', () => {
  for (const reader of ['reads', 'stalls', 'never'] as const) {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      it(`${reader} reader, seed ${seed}`, () => run(seed, reader));
    }
  }
});
