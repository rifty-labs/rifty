import type { ModuleAnalysis } from '@riftydev/runtime-js/internal';
import { describe, expect, it } from 'vitest';
import { packTemplate, templateIndex } from '../src/template-layer-encode.ts';
import { TIMES } from './layer-state.ts';

const enc = new TextEncoder();

describe('templateIndex.analysis chunked UTF-16 decode & caching', () => {
  it('decodes short, >32 KiB, and non-ASCII UTF-16 records identically and caches per template view', () => {
    const shortAnalysis: ModuleAnalysis = {
      syntax: 'cjs',
      cjs: {
        helpers: ['__h0', '__h1'],
        edits: [{ start: 0, end: 4, text: 'x' }],
      },
    };
    // >32 KiB UTF-16 (>16,384 code units) crossing multiple 4,096-unit chunks, with BMP & astral Unicode
    const longEdits: Array<NonNullable<NonNullable<ModuleAnalysis['cjs']>['edits']>[number]> = [];
    for (let i = 0; i < 600; i++) {
      if (i % 3 === 0) {
        longEdits.push({
          start: i * 20,
          end: i * 20 + 8,
          open: `/* 日本語-${i}-😀 */(`,
          close: `)/* é-${i} */`,
          ...(i % 2 === 0 ? { value: true as const } : {}),
        });
      } else {
        longEdits.push({
          start: i * 20,
          end: i * 20 + 5,
          text: `__helper_${i}_π_🚀`,
        });
      }
    }
    const longAnalysis: ModuleAnalysis = {
      syntax: 'cjs',
      cjs: {
        helpers: ['__日本語_α', '__emoji_🎉'],
        edits: longEdits,
      },
    };
    const esmAnalysis: ModuleAnalysis = { syntax: 'esm' };

    const pack = packTemplate([
      { path: '/', dir: true, times: TIMES },
      {
        path: '/short.js',
        dir: false,
        bytes: enc.encode('a'),
        times: TIMES,
        analysis: shortAnalysis,
      },
      {
        path: '/long.js',
        dir: false,
        bytes: enc.encode('b'),
        times: TIMES,
        analysis: longAnalysis,
      },
      { path: '/esm.js', dir: false, bytes: enc.encode('c'), times: TIMES, analysis: esmAnalysis },
    ]);
    const index = templateIndex(pack);

    const shortBytes = index.get('/short.js')!.bytes;
    const longBytes = index.get('/long.js')!.bytes;
    const esmBytes = index.get('/esm.js')!.bytes;

    const gotShort = index.analysis(shortBytes);
    const gotLong = index.analysis(longBytes);
    const gotEsm = index.analysis(esmBytes);

    expect(gotShort?.syntax).toBe('cjs');
    expect(gotShort?.cjs?.helpers).toEqual(['__h0', '__h1']);
    expect(gotShort?.cjs?.edits).toEqual([{ start: 0, end: 4, text: 'x' }]);

    expect(gotLong?.syntax).toBe('cjs');
    expect(gotLong?.cjs?.helpers).toEqual(['__日本語_α', '__emoji_🎉']);
    expect(gotLong?.cjs?.edits).toHaveLength(600);
    expect(gotLong?.cjs?.edits?.[0]).toEqual(longEdits[0]);
    expect(gotLong?.cjs?.edits?.[1]).toEqual(longEdits[1]);
    expect(gotLong?.cjs?.edits?.[599]).toEqual(longEdits[599]);

    expect(gotEsm?.syntax).toBe('esm');
    expect(gotEsm?.cjs).toBeUndefined();

    // Cached per template view: second lookup returns the exact same object without re-decoding
    expect(index.analysis(longBytes)).toBe(gotLong);
    expect(index.analysis(shortBytes)).toBe(gotShort);

    // A copy (modified / non-template Uint8Array) returns undefined
    expect(index.analysis(new Uint8Array(longBytes))).toBeUndefined();
  });

  it('decodes >32 KiB non-ASCII analysis records cleanly even after guest replaces intrinsics', () => {
    const edits = Array.from({ length: 500 }, (_, i) => ({
      start: i * 10,
      end: i * 10 + 4,
      text: `val_${i}_λ_🌟`,
    }));
    const pack = packTemplate([
      { path: '/', dir: true, times: TIMES },
      {
        path: '/mod.js',
        dir: false,
        bytes: enc.encode('module.exports = 1;'),
        times: TIMES,
        analysis: { syntax: 'cjs', cjs: { helpers: ['__a', '__b'], edits } },
      },
    ]);
    const index = templateIndex(pack);
    const bytes = index.get('/mod.js')!.bytes;

    const poison = () => {
      throw new Error('replaced intrinsic ran');
    };
    const origFromCharCode = String.fromCharCode;
    const origJsonParse = JSON.parse;
    const origWmGet = WeakMap.prototype.get;
    const origArr0 = Object.getOwnPropertyDescriptor(Array.prototype, 0);
    const origLen = Array.prototype.length;
    let decoded: ModuleAnalysis | undefined;
    try {
      String.fromCharCode = poison;
      JSON.parse = poison;
      WeakMap.prototype.get = poison;
      Object.defineProperty(Array.prototype, 0, {
        configurable: true,
        get: poison,
        set: poison,
      });
      decoded = index.analysis(bytes);
    } finally {
      String.fromCharCode = origFromCharCode;
      JSON.parse = origJsonParse;
      WeakMap.prototype.get = origWmGet;
      if (origArr0) Object.defineProperty(Array.prototype, 0, origArr0);
      else Reflect.deleteProperty(Array.prototype, 0);
      Array.prototype.length = origLen;
    }

    expect(decoded?.syntax).toBe('cjs');
    expect(decoded?.cjs?.edits).toHaveLength(500);
    expect(decoded?.cjs?.edits?.[499]).toEqual(edits[499]);
  });
});
