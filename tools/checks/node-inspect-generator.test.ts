/**
 * `generate-node-inspect.mjs` (ADR-0580 conveyor, ADR-0663): the committed output is the
 * generator's (drift; the vendored text is `node-events-generator.test.ts`'s), an upstream change
 * under an edit reds it, and the generated ICU width table answers what Node's `getStringWidth` does.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { icuStringWidth } from '../../packages/io/src/repl/string-width.ts';
import { VENDOR } from '../publishing/generate-node-events.mjs';
import { OWN, generate, withOwn } from '../publishing/generate-node-inspect.mjs';

const LIVE = process.version === 'v24.16.0'; // CI runs v24.16.0; the sha256 pins hold elsewhere.
type Icu = { getStringWidth(s: string): number };
const binding = (id: string): unknown =>
  (process as unknown as { binding(id: string): unknown }).binding(id);

describe('generate-node-inspect', () => {
  it('the committed output is what the generator writes (drift check)', async () => {
    if (!LIVE) return; // the width table is read from live Node's icu
    await expect(generate('--check')).resolves.toBeDefined();
  });

  it('reds where upstream no longer has a declaration or a read rifty replaces', () => {
    const text = readFileSync(join(VENDOR, 'lib/internal/util/inspect.js'), 'utf8');
    expect(() => withOwn(text)).not.toThrow();
    for (const anchor of [...OWN, "'<pending>'", 'kObjectType);'])
      expect(() => withOwn(text.replaceAll(anchor, `${anchor.slice(0, -1)}_`)), anchor).toThrow();
  });

  it("a string's width is the sum of its code points' (live icu)", () => {
    if (!LIVE) return;
    const icu = binding('icu') as Icu;
    // Seeded: code points from every plane, lone surrogates, combining marks, emoji, CJK, controls.
    let seed = 0x5eed;
    const next = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed % n;
    };
    const pools = [0x80, 0x800, 0x10000, 0x110000, 0x300];
    for (let i = 0; i < 20_000; i++) {
      let s = '';
      for (let n = next(8); n >= 0; n--) {
        const pool = pools[next(pools.length)] as number;
        const cp = pool === 0x300 ? 0x300 + next(0x70) : next(pool);
        s += cp >= 0xd800 && cp <= 0xdfff ? String.fromCharCode(cp) : String.fromCodePoint(cp);
      }
      for (const z of ['\u200d', '\ufe0f', '\u{1f468}\u200d\u{1f469}', '\u{1f1fa}\u{1f1f8}'])
        if (next(16) === 0) s += z;
      if (icuStringWidth(s) !== icu.getStringWidth(s))
        expect({ s, width: icuStringWidth(s) }).toEqual({ s, width: icu.getStringWidth(s) });
    }
  });
});
