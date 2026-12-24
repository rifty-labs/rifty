/**
 * Differential suite (ADR-0557 §5, ADR-0577): the guest's TextEncoder/TextDecoder (Node's
 * `encoding.js` over the guest's UTF-8 codec) against Node's own on the same inputs. The corpus
 * of every encoding runs in the real guest: `isolate-host/tests/text-decoder.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import {
  TextDecoder as GuestDecoder,
  TextEncoder as GuestEncoder,
} from '../src/guest/node-encoding.ts';
import { encodeLatin1, encodeUtf8, encodeUtf16le } from '../src/guest/text-codec.ts';

// Deterministic PRNG so a failure reproduces.
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Bytes biased toward UTF-8 edge structure: leads, continuations, boundaries. */
function randomBytes(rand: () => number, n: number): Uint8Array {
  const pool = [
    0x00, 0x41, 0x7f, 0x80, 0xbf, 0xc0, 0xc1, 0xc2, 0xdf, 0xe0, 0xed, 0xef, 0xf0, 0xf4, 0xf5, 0xff,
    0x9f, 0xa0, 0x8f, 0x90,
  ];
  return Uint8Array.from({ length: n }, () =>
    rand() < 0.6 ? (pool[Math.floor(rand() * pool.length)] as number) : Math.floor(rand() * 256),
  );
}

describe('guest UTF-8 codec vs Node', () => {
  it('decode matches on 4000 random byte strings, one-shot and streamed in random chunks', () => {
    const rand = prng(1);
    for (let i = 0; i < 4000; i++) {
      const bytes = randomBytes(rand, Math.floor(rand() * 24));
      expect(new GuestDecoder().decode(bytes)).toBe(new TextDecoder().decode(bytes));
      const g = new GuestDecoder();
      const n = new TextDecoder();
      let gs = '';
      let ns = '';
      for (let at = 0; at < bytes.length; ) {
        const step = 1 + Math.floor(rand() * 4);
        const chunk = bytes.subarray(at, at + step);
        gs += g.decode(chunk, { stream: true });
        ns += n.decode(chunk, { stream: true });
        at += step;
      }
      expect(gs + g.decode()).toBe(ns + n.decode());
    }
  });

  it('fatal mode throws exactly when Node throws', () => {
    const rand = prng(2);
    for (let i = 0; i < 2000; i++) {
      const bytes = randomBytes(rand, Math.floor(rand() * 12));
      let nodeError: unknown;
      let nodeOut: string | undefined;
      try {
        nodeOut = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch (e) {
        nodeError = e;
      }
      if (nodeError === undefined) {
        expect(new GuestDecoder('utf-8', { fatal: true }).decode(bytes)).toBe(nodeOut);
      } else {
        expect(() => new GuestDecoder('utf-8', { fatal: true }).decode(bytes)).toThrow(
          (nodeError as Error).message,
        );
      }
    }
  });

  it('BOM handling matches (default strips once per stream, ignoreBOM keeps)', () => {
    const bom = Uint8Array.from([0xef, 0xbb, 0xbf, 0x61, 0xef, 0xbb, 0xbf]);
    expect(new GuestDecoder().decode(bom)).toBe(new TextDecoder().decode(bom));
    expect(new GuestDecoder('utf8', { ignoreBOM: true }).decode(bom)).toBe(
      new TextDecoder('utf8', { ignoreBOM: true }).decode(bom),
    );
  });

  it('a BOM after an invalid byte is kept, as Node (only a leading BOM is stripped)', () => {
    for (const bytes of [
      [255, 239, 187, 191, 97],
      [0x61, 239, 187, 191],
      [0xc2, 239, 187, 191],
    ]) {
      const input = Uint8Array.from(bytes);
      expect(new GuestDecoder().decode(input)).toBe(new TextDecoder().decode(input));
    }
  });

  it('encode and encodeInto match, lone surrogates included', () => {
    const rand = prng(3);
    const units = [
      0x41, 0x7ff, 0x800, 0xd7ff, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xe000, 0xffff, 0xe9,
    ];
    for (let i = 0; i < 2000; i++) {
      const s = String.fromCharCode(
        ...Array.from({ length: Math.floor(rand() * 10) }, () =>
          rand() < 0.5
            ? (units[Math.floor(rand() * units.length)] as number)
            : Math.floor(rand() * 0x10000),
        ),
      );
      expect(Array.from(new GuestEncoder().encode(s))).toEqual(
        Array.from(new TextEncoder().encode(s)),
      );
      const size = Math.floor(rand() * 12);
      const a = new Uint8Array(size);
      const b = new Uint8Array(size);
      expect(new GuestEncoder().encodeInto(s, a)).toEqual(new TextEncoder().encodeInto(s, b));
      expect(Array.from(a)).toEqual(Array.from(b));
    }
  });

  it('whole inputs past the codec buffer (pairs at the flush edge, invalid runs) match', () => {
    const rand = prng(4);
    const pieces = [
      [0x61],
      [0xc3, 0xa9],
      [0xe2, 0x82, 0xac],
      [0xf0, 0x9f, 0x98, 0x80],
      [0xff],
      [0xed, 0xa0, 0x80],
    ];
    for (const size of [0x7fff, 0x8000, 0x8001, 0x10000 + 3, 300_000]) {
      const bytes: number[] = [];
      while (bytes.length < size)
        bytes.push(...(pieces[Math.floor(rand() * pieces.length)] as number[]));
      const input = Uint8Array.from(bytes);
      expect(new GuestDecoder().decode(input)).toBe(new TextDecoder().decode(input));
      const astral = Uint8Array.from(
        { length: size * 4 },
        (_, i) => [0xf0, 0x9f, 0x98, 0x80][i % 4] as number,
      );
      expect(new GuestDecoder().decode(astral)).toBe(new TextDecoder().decode(astral));
    }
  });
});

describe("the stdio sink's native encodes vs Node's Buffer.from", () => {
  const ENCODES = [
    ['utf8', encodeUtf8],
    ['latin1', encodeLatin1],
    ['ascii', encodeLatin1],
    ['utf16le', encodeUtf16le],
  ] as const;
  const same = (s: string): void => {
    for (const [encoding, encode] of ENCODES)
      expect(
        Buffer.compare(encode(s), Buffer.from(s, encoding)),
        `${encoding} ${JSON.stringify(s.slice(0, 20))}`,
      ).toBe(0);
  };

  it('edges: empty, non-BMP, lone and reversed surrogates, past U+00FF, odd lengths', () => {
    for (const s of [
      '',
      'a',
      '\u{1F600}',
      'a\u{1F600}b',
      '\uD800',
      '\uDC00',
      '\uDC00\uD800',
      'x\uDBFF',
      '\uD83D\uD83D\uDE00',
      '\u00e9\u00ff\u0100\u20ac\uffff',
      '\u007f\u0080\u07ff\u0800',
      'abc',
    ])
      same(s);
  });

  it('2000 random strings over the edge code units', () => {
    const rand = prng(5);
    const units = [
      0x0, 0x7f, 0x80, 0xff, 0x100, 0x7ff, 0x800, 0xd7ff, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xe000,
      0xffff,
    ];
    for (let i = 0; i < 2000; i++)
      same(
        String.fromCharCode(
          ...Array.from({ length: Math.floor(rand() * 12) }, () =>
            rand() < 0.5
              ? (units[Math.floor(rand() * units.length)] as number)
              : Math.floor(rand() * 0x10000),
          ),
        ),
      );
  });

  it('a 10 MB string, astral pairs across every offset', () => {
    same('\u00e9\u{1F600}a'.repeat(2_500_000));
  });
});

// Long ASCII runs are read in place (a view over the input, `ASCII_RUN` and up): runs either side of
// that length and of a flush (32 768 units), cut by a multi-byte or broken sequence, a BOM, an input
// at an odd offset of a larger or shared buffer — one-shot and fatal, as Node decodes them.
describe('guest UTF-8 decode of long ASCII runs vs Node', () => {
  const ascii = (rand: () => number, n: number) =>
    Array.from({ length: n }, () => 0x20 + Math.floor(rand() * 0x5f));
  const pieces = [
    [0xc3, 0xa9],
    [0xe2, 0x82, 0xac],
    [0xf0, 0x9f, 0x98, 0x80],
    [0xc3],
    [0xed, 0xa0, 0x80],
    [0xff],
    [0xef, 0xbb, 0xbf],
    [0x00, 0x7f],
  ];
  const lengths = [1, 62, 63, 64, 65, 200, 4096, 32_766, 32_767, 32_768, 32_769, 70_000];

  function inputs(): Uint8Array[] {
    const rand = prng(7);
    const out: Uint8Array[] = [];
    for (const a of lengths)
      for (const piece of pieces)
        for (const b of [0, 63, 64, 40_000]) {
          const bytes = [...ascii(rand, a), ...piece, ...ascii(rand, b)];
          out.push(Uint8Array.from(bytes));
          const big = new Uint8Array(bytes.length + 7);
          big.set(bytes, 3);
          out.push(big.subarray(3, 3 + bytes.length));
          const shared = new Uint8Array(new SharedArrayBuffer(bytes.length + 5));
          shared.set(bytes, 5 - (bytes.length % 2));
          out.push(shared.subarray(5 - (bytes.length % 2), 5 - (bytes.length % 2) + bytes.length));
        }
    return out;
  }

  it('decode, fatal and ignoreBOM answer as Node over each input', () => {
    for (const bytes of inputs()) {
      expect(new GuestDecoder().decode(bytes)).toBe(new TextDecoder().decode(bytes));
      expect(new GuestDecoder('utf-8', { ignoreBOM: true }).decode(bytes)).toBe(
        new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes),
      );
      let node: string | Error;
      try {
        node = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch (e) {
        node = e as Error;
      }
      if (typeof node === 'string')
        expect(new GuestDecoder('utf-8', { fatal: true }).decode(bytes)).toBe(node);
      else
        expect(() => new GuestDecoder('utf-8', { fatal: true }).decode(bytes)).toThrow(
          node.message,
        );
    }
  });

  // A short run lands in the flush buffer: it must not run past it when the buffer is nearly full.
  it('a short ASCII run after nearly a flush of other units answers as Node', () => {
    for (const before of [32_700, 32_706, 32_740, 32_766, 32_767, 32_768])
      for (const run of [2, 20, 63]) {
        const bytes = new TextEncoder().encode(
          `${'\u00e9'.repeat(before)}${'a'.repeat(run)}\u00e9`,
        );
        expect(new GuestDecoder().decode(bytes)).toBe(new TextDecoder().decode(bytes));
        const astral = new TextEncoder().encode(`${'é'.repeat(before)}${'a'.repeat(run)}😀`);
        expect(new GuestDecoder('utf-8', { fatal: true }).decode(astral)).toBe(
          new TextDecoder('utf-8', { fatal: true }).decode(astral),
        );
      }
  });

  it('reads no typed-array accessor a guest replaced after load', () => {
    const proto = Object.getPrototypeOf(Uint8Array.prototype) as object;
    const saved = ['buffer', 'byteOffset', 'length'].map(
      (k) => [k, Object.getOwnPropertyDescriptor(proto, k)] as const,
    );
    const text = `${'a'.repeat(100)}é${'b'.repeat(100)}`;
    const bytes = new TextEncoder().encode(`xyz${text}`).subarray(3);
    const evil = new Uint8Array(Array.from({ length: 300 }, () => 0x5a));
    try {
      for (const [k] of saved)
        Object.defineProperty(proto, k, {
          configurable: true,
          get: () => (k === 'buffer' ? evil.buffer : k === 'byteOffset' ? 0 : 5),
        });
      expect(new GuestDecoder().decode(bytes)).toBe(text);
    } finally {
      for (const [k, d] of saved) Object.defineProperty(proto, k, d as PropertyDescriptor);
    }
  });
});
