/**
 * `generate-node-readline.mjs` (ADR-0580 conveyor): the vendored text is live Node v24.16.0's,
 * whole modules reach esbuild byte for byte, the committed output is the generator's (drift), and
 * the generated ICU width table answers what Node's `getStringWidth` answers.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { icuStringWidth } from '../../packages/io/src/internals/inspect-bindings.ts';
import { VENDOR as EVENTS_VENDOR } from '../publishing/generate-node-events.mjs';
import { PINS, VENDOR, WHOLE, generate } from '../publishing/generate-node-readline.mjs';

const LIVE = process.version === 'v24.16.0'; // CI runs v24.16.0; the sha256 pins hold elsewhere.
type Icu = { getStringWidth(s: string): number };
const binding = (id: string): unknown =>
  (process as unknown as { binding(id: string): unknown }).binding(id);

describe('generate-node-readline', () => {
  it("the vendored files are live Node v24.16.0's text", async () => {
    if (!LIVE) return;
    const natives = binding('natives') as Record<string, string>;
    for (const path of Object.keys(PINS)) {
      const id = path.replace(/^lib\//, '').replace(/\.js$/, '');
      expect(await readFile(join(VENDOR, path), 'utf8'), id).toBe(natives[id]);
    }
  });

  it('the committed output is what the generator writes (drift check); whole modules unedited', async () => {
    if (!LIVE) return; // the width table is read from live Node's icu
    const { built } = await generate('--check');
    const modules = built.modules as { id: string; kind: string; text: string }[];
    expect(modules.filter((m) => m.kind === 'whole').map((m) => m.id)).toEqual([...WHOLE].sort());
    for (const { id, kind, text } of modules) {
      if (kind !== 'whole') continue;
      const vendor = `lib/${id}.js` in PINS ? VENDOR : EVENTS_VENDOR; // `internal/assert`: events'
      expect(text, id).toBe(await readFile(join(vendor, `lib/${id}.js`), 'utf8'));
    }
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
