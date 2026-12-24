/** Seeded boundary parity: the guest codecs run as shipped; Node supplies the oracle. */
import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { TextDecoder as GuestDecoder } from '../src/guest/node-encoding.ts';
import { decodeUtf8 } from '../src/guest/text-codec.ts';
import { readUtf16 } from '../src/template-layer-encode.ts';

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

function outcome(run: () => string): string | { name: string; message: string; code: unknown } {
  try {
    return run();
  } catch (error) {
    const e = error as Error & { code?: unknown };
    return { name: e.name, message: e.message, code: e.code };
  }
}

const FLUSH = 0x8000;
const encoder = new TextEncoder();
const pieces = [
  [0xc3, 0xa9],
  [0xe2, 0x82, 0xac],
  [0xf0, 0x9f, 0x98, 0x80],
  [0xf4, 0x8f, 0xbf, 0xbf],
  [0xed, 0xa0, 0x80],
  [0xed, 0xbf, 0xbf],
  [0xe0, 0x80, 0x80],
  [0xf0, 0x80, 0x80, 0x80],
  [0xf4, 0x90, 0x80, 0x80],
  [0x80, 0xff],
  [0xe2, 0x82],
  [0xf0, 0x9f, 0x98],
];

function input(bytes: Uint8Array, offset: number, shared: boolean): Uint8Array {
  const buffer = shared
    ? new SharedArrayBuffer(bytes.length + offset + 3)
    : new ArrayBuffer(bytes.length + offset + 3);
  const backing = new Uint8Array(buffer).fill(0xff);
  backing.set(bytes, offset);
  return backing.subarray(offset, offset + bytes.length);
}

describe('seeded UTF-8 flush boundaries vs Node', () => {
  it('direct codec, TextDecoder and streaming agree for all fatal/BOM options (seed 0x1439)', () => {
    const rand = random(0x1439);
    let row = 0;
    for (const boundary of [FLUSH, 2 * FLUSH, 3 * FLUSH])
      for (const delta of [-2, -1, 0, 1, 2])
        for (const run of [0, 1, 62, 63, 64, 65]) {
          // Non-ASCII fills the units scratch; the following ASCII run straddles its end.
          const prefix = encoder.encode('é'.repeat(boundary + delta));
          const piece = pieces[rand() % pieces.length] as number[];
          const tail = (row & 2) === 0 ? encoder.encode('abc😀é') : new Uint8Array();
          for (const bom of [false, true]) {
            const bytes = new Uint8Array(
              (bom ? 3 : 0) + prefix.length + run + piece.length + tail.length,
            );
            let at = 0;
            if (bom) {
              bytes.set([0xef, 0xbb, 0xbf]);
              at = 3;
            }
            bytes.set(prefix, at);
            at += prefix.length;
            bytes.fill(0x61, at, at + run);
            at += run;
            bytes.set(piece, at);
            bytes.set(tail, at + piece.length);
            const view = input(bytes, 1 + (row % 2), (row & 2) !== 0);
            for (const fatal of [false, true])
              for (const ignoreBOM of [false, true]) {
                const options = { fatal, ignoreBOM };
                const label = `row=${row} boundary=${boundary} delta=${delta} run=${run} bom=${bom} fatal=${fatal} ignoreBOM=${ignoreBOM}`;
                const want = outcome(() => new TextDecoder('utf8', options).decode(view));
                expect(
                  outcome(() => decodeUtf8(view, fatal, ignoreBOM)),
                  label,
                ).toEqual(want);
                expect(
                  outcome(() => new GuestDecoder('utf8', options).decode(view)),
                  label,
                ).toEqual(want);
                const streamed = (decoder: TextDecoder | InstanceType<typeof GuestDecoder>) => {
                  // Split a leading BOM, then the final multi-byte/invalid sequence.
                  let out = '';
                  let start = 0;
                  for (const end of [1, 2, at + 1, at + 2, view.length]) {
                    out += decoder.decode(view.subarray(start, end), { stream: true });
                    start = end;
                  }
                  return out + decoder.decode();
                };
                expect(
                  outcome(() => streamed(new GuestDecoder('utf8', options))),
                  label,
                ).toEqual(outcome(() => streamed(new TextDecoder('utf8', options))));
              }
            row++;
          }
        }
  });

  it('an ASCII run past a flush is read in flush-sized parts: one argument list never outgrows the stack', () => {
    // Uncapped, one `fromCharCode` call over a 200 kB run already throws RangeError (V8 13.6).
    for (const size of [FLUSH - 1, FLUSH, FLUSH + 1, 2 * FLUSH + 1, 1_048_579])
      for (const [lead, trail] of [
        ['', ''],
        ['é', '😀'],
      ]) {
        const bytes = encoder.encode(`${lead}${'a'.repeat(size)}${trail}`);
        const view = input(bytes, 1 + (size % 2), size % 2 === 0);
        const label = `size=${size} lead=${JSON.stringify(lead)}`;
        const want = new TextDecoder().decode(view);
        expect(
          outcome(() => decodeUtf8(view, true, false)),
          label,
        ).toBe(want);
        expect(
          outcome(() => new GuestDecoder().decode(view)),
          label,
        ).toBe(want);
      }
  });
});

// Runs are scanned only for an input whose first KiB (after a dropped BOM) is half or more in ASCII runs
// of 64 and up: the choice is made once per input. Both sides of it, and the shapes above behind an ASCII first KiB.
describe('UTF-8 decode on both sides of its per-input choice vs Node', () => {
  const PROBE = 1024;
  function agree(bytes: Uint8Array, label: string): void {
    const view = input(bytes, 1 + (bytes.length % 2), bytes.length % 3 === 0);
    for (const fatal of [false, true])
      for (const ignoreBOM of [false, true]) {
        const options = { fatal, ignoreBOM };
        const want = outcome(() => new TextDecoder('utf8', options).decode(view));
        const at = `${label} fatal=${fatal} ignoreBOM=${ignoreBOM}`;
        expect(
          outcome(() => decodeUtf8(view, fatal, ignoreBOM)),
          at,
        ).toEqual(want);
        expect(
          outcome(() => new GuestDecoder('utf8', options).decode(view)),
          at,
        ).toEqual(want);
      }
  }
  const concat = (...parts: (Uint8Array | number[])[]) => {
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };
  const ascii = (n: number) => new Uint8Array(n).fill(0x61);

  it('a first KiB with 511, 512 or 513 bytes in long ASCII runs, its edge cut by a sequence or moved by a BOM', () => {
    // Runs of 63 between lone continuation bytes: none of them long.
    const shortRuns = (n: number) => {
      const bytes = ascii(n);
      for (let k = 0; k < n; k += 64) bytes[k] = 0x80;
      return bytes;
    };
    for (const long of [63, 64, 65, 511, 512, 513])
      for (const bom of [false, true])
        for (const cut of [0, 1, 2, 3])
          for (const rest of [
            ascii(FLUSH + 5),
            concat(encoder.encode('é'.repeat(FLUSH - 10)), ascii(20), [0xf0, 0x9f, 0x98, 0x80]),
            concat(ascii(63), [0xed, 0xa0, 0x80], ascii(64), [0xe2, 0x82]),
          ]) {
            // A run of `long`, then short runs; a 4-byte sequence straddles the window's end.
            const head = concat(ascii(long), shortRuns(PROBE - long));
            const lead = concat(bom ? [0xef, 0xbb, 0xbf] : [], head.subarray(0, PROBE - cut));
            const bytes = concat(lead, [0xf0, 0x9f, 0x98, 0x80], rest);
            agree(bytes, `long=${long} bom=${bom} cut=${cut} rest=${rest.length}`);
          }
    // A long run that starts inside the window and ends past it; leads unlike their bodies.
    for (const inside of [1, 40, 63, 64, 65])
      agree(
        concat(shortRuns(PROBE - inside), ascii(inside + 5000), [0xc3, 0xa9]),
        `inside=${inside}`,
      );
    agree(encoder.encode(`${'x'.repeat(45)}я`.repeat(2000)), 'runs of 45');
    agree(encoder.encode(`${'x'.repeat(2048)}${'Привет, мир. 42; '.repeat(3000)}`), 'ASCII lead');
    agree(
      encoder.encode(`${'Привет, мир. 42; '.repeat(80)}${'x'.repeat(70_000)}é`),
      'Cyrillic lead',
    );
    for (const n of [0, 1, 15, 16, 17, 63, 64, 65, 127, 128, 129, PROBE - 1, PROBE, PROBE + 1])
      for (const high of [0, 1, 2, 3]) {
        const bytes = ascii(n);
        for (let k = 0; k < high && k < n; k++) bytes[n - 1 - 8 * k] = 0xc3;
        agree(bytes, `short n=${n} high=${high}`);
      }
  });

  it('runs scanned after an ASCII first KiB: a short run at a flush, a long run across one, a cut sequence', () => {
    const lead = ascii(PROBE);
    for (const before of [32_700, 32_706, 32_740, 32_766, 32_767, 32_768])
      for (const run of [1, 2, 20, 63, 64, 65])
        for (const end of [[0xc3, 0xa9], [0xf0, 0x9f, 0x98, 0x80], [0xf0, 0x9f], [0xff]])
          agree(
            concat(lead, encoder.encode('é'.repeat(before)), ascii(run), end),
            `before=${before} run=${run} end=${end.length}`,
          );
    for (const size of [FLUSH - 1, FLUSH, FLUSH + 1, 2 * FLUSH + 1, 300_001])
      agree(concat(lead, [0xc3, 0xa9], ascii(size), [0xf0, 0x9f, 0x98, 0x80]), `size=${size}`);
  });
});

describe('seeded UTF-16 scratch reuse vs Node', () => {
  it('refuses both ends outside a DataView even when its backing buffer has those bytes', () => {
    const bytes = new Uint8Array(24).fill(0x41);
    const view = new DataView(bytes.buffer, 5, 10);
    expect(readUtf16(view, 1, 4)).toBe('\u4141'.repeat(4));
    expect(() => readUtf16(view, -2, 2)).toThrow(RangeError);
    expect(() => readUtf16(view, 8, 2)).toThrow(RangeError);
  });

  it('grows and shrinks, keeps old strings and reads odd/even view offsets (seed 0x1626)', () => {
    const rand = random(0x1626);
    const edges = [
      0, 1, 1022, 1023, 1024, 1025, 1026, 4094, 4095, 4096, 4097, 4098, 8191, 8192, 8193,
    ];
    const lengths = [...edges, ...edges.toReversed(), 65_537, 1, 0];
    for (let i = 0; i < 96; i++) lengths.push(edges[rand() % edges.length] as number);
    const answers: { got: string; want: string }[] = [];
    for (const [row, units] of lengths.entries()) {
      const offset = 1 + (row % 2);
      const bytes = Buffer.alloc(2 * units);
      for (let i = 0; i < units; i++) bytes.writeUInt16LE(rand() >>> 16, 2 * i);
      const viewBytes = input(bytes, offset + 1, (row & 2) !== 0);
      const view = new DataView(viewBytes.buffer, offset, 1 + 2 * units);
      const want = bytes.toString('utf16le');
      const got = readUtf16(view, 1, units);
      expect(got, `row=${row} units=${units}`).toBe(want);
      answers.push({ got, want });
      new Uint8Array(viewBytes.buffer).fill(0x58);
    }
    for (const { got, want } of answers) expect(got).toBe(want);
  });
});
