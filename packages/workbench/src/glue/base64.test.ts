import { Buffer } from 'node:buffer';
import { Buffer as IoBuffer } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import { base64ToBytes, bytesToBase64, utf8ToBase64 } from './base64.ts';

// Oracle: Node's Buffer base64 (RFC 4648 §4, padded) — the alphabet `btoa`/`atob` speak.
const bytesOf = (length: number, seed = 1) =>
  Uint8Array.from({ length }, (_, i) => (i * 167 + seed * 31 + (i >> 8)) & 0xff);

describe('glue base64 (byte-exact, standard padded alphabet)', () => {
  it('every byte value and every length mod 3, as Buffer encodes them', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    for (const bytes of [all, ...[0, 1, 2, 3, 4, 5].map((n) => all.subarray(0, n))]) {
      const text = bytesToBase64(bytes);
      expect(text).toBe(Buffer.from(bytes).toString('base64'));
      expect(base64ToBytes(text)).toEqual(bytes);
    }
  });

  it('a chunk boundary (0x8000) inside a triple, and several chunks', () => {
    for (const length of [0x8000 - 1, 0x8000, 0x8000 + 1, 0x8000 + 2, 3 * 0x8000 + 1]) {
      const bytes = bytesOf(length, length);
      const text = bytesToBase64(bytes);
      expect(text).toBe(Buffer.from(bytes).toString('base64'));
      expect(base64ToBytes(text)).toEqual(bytes);
    }
  });

  // The tier projection's facade text (`dep-snapshot-runtime-tier.ts`), formerly io's
  // `Buffer.from(text).toString('base64')`: the same bytes as Node's and io's for every string.
  it('a string as Buffer encodes it: UTF-8, a lone surrogate as U+FFFD', () => {
    const everyCodeUnit = String.fromCharCode(...Array.from({ length: 0x10000 }, (_, i) => i));
    for (const text of [
      '',
      'export default 1;\n',
      'é€😀',
      '\uD800',
      '\uDC00',
      '\uDC00\uD800',
      'a\uD800b',
      'x\uDBFF',
      '\uD83D\uDE00\uD83D',
      everyCodeUnit,
      'ü😀\uDFFF'.repeat(0x8000),
    ]) {
      expect(utf8ToBase64(text)).toBe(Buffer.from(text).toString('base64'));
      expect(utf8ToBase64(text)).toBe(IoBuffer.from(text).toString('base64'));
    }
  });

  it('malformed text throws as atob does: no URL-safe alphabet, no lenient decode', () => {
    for (const text of ['-_8=', 'A', 'AB=C', 'é']) {
      expect(() => base64ToBytes(text)).toThrow(
        expect.objectContaining({ name: 'InvalidCharacterError' }),
      );
    }
  });
});
