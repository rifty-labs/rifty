/**
 * The discipline's input bound and ack order (ADR-0619): 65 536 unread slots
 * (a byte, or a cooked EOF record) are acked on receive; past that the writer
 * waits. Acks leave in frame order; INTR acts on receive whatever is held.
 */
import { describe, expect, it } from 'vitest';
import { TerminalLineDiscipline } from '../src/terminal-line-discipline.ts';

const BOUND = 65_536;
const encode = (text: string) => new TextEncoder().encode(text);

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
  it('acks 65 536 unread slots on receive and holds the 65 537th, a ^D EOF record', async () => {
    const { tty } = discipline();
    const acked: number[] = [];
    // 16 full canonical lines: 4095 bytes and NL, 4096 slots each.
    const line = encode(`${'x'.repeat(4095)}\n`);
    for (let i = 0; i < 16; i++) tty.write(line, () => acked.push(i));
    expect(acked).toHaveLength(16);
    tty.write(encode('\x04'), () => acked.push(16));
    expect(acked).toHaveLength(16);
    expect((await tty.read())?.length).toBe(4096);
    expect(acked).toHaveLength(17);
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

/**
 * Frames: whole cooked lines (slots = bytes), `^D` on an empty line (1 slot),
 * INTR (flushes every slot), then the input end. The writer may send the next
 * frame before the previous ack, as several page writers can.
 */
async function run(seed: number, reader: Reader): Promise<void> {
  const next = prng(seed);
  const { tty, interrupts } = discipline();
  const acks: number[] = [];
  let sent = 0;
  let ackedSlots = 0;
  let consumed = 0;
  let accepted = 0;
  const slotsOf: number[] = [];
  const check = (): void => {
    // Acks leave in frame order.
    expect(acks).toEqual(Array.from({ length: acks.length }, (_, i) => i));
    // Acked on receive and still unread: never past the bound.
    expect(ackedSlots - consumed).toBeLessThanOrEqual(BOUND);
  };
  const send = (bytes: Uint8Array, slots: number): void => {
    const frame = sent++;
    slotsOf[frame] = slots;
    accepted += slots;
    tty.write(bytes, () => {
      acks.push(frame);
      ackedSlots += slotsOf[frame] as number;
    });
  };
  const readOne = async (): Promise<void> => {
    const chunk = await tty.read();
    consumed += chunk === null ? 1 : chunk.length;
  };
  for (let step = 0; step < 300; step++) {
    const roll = next();
    if (roll < 0.04) {
      const before = interrupts();
      send(encode('\x03'), 0);
      // INTR acts on receive, whatever the buffer holds; its flush consumes every slot.
      expect(interrupts()).toBe(before + 1);
      consumed = accepted;
    } else if (roll < 0.12) send(encode('\x04'), 1);
    else {
      const length = Math.floor(next() * 4096);
      send(encode(`${'y'.repeat(length)}\n`), length + 1);
    }
    if (reader === 'reads' || (reader === 'stalls' && next() < 0.2)) {
      for (let n = Math.floor(next() * 4); n > 0 && accepted - consumed > 0; n--) await readOne();
    }
    check();
  }
  const end = sent++;
  tty.end(() => acks.push(end));
  check();
  // A reader draining everything releases every held ack, the end's last.
  while (accepted - consumed > 0) await readOne();
  check();
  expect(acks).toHaveLength(sent);
}

describe('TerminalLineDiscipline ack order (property, fixed seeds)', () => {
  for (const reader of ['reads', 'stalls', 'never'] as const) {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      it(`${reader} reader, seed ${seed}`, () => run(seed, reader));
    }
  }
});
