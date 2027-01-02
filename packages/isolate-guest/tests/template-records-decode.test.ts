import { type ModuleAnalysis, planEsmModule } from '@riftydev/runtime-js/internal';
import { describe, expect, it } from 'vitest';
import { decodeEsmPlanRecord } from '../../runtime-js/src/module-loader/esm-plan-record.ts';
import { decodeEsmPlanBytes } from '../src/guest/template-records.ts';
import { packTemplate, readUtf16, templateIndex } from '../src/template-layer-encode.ts';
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

  it('deep-freezes cached ModuleAnalysis so callers cannot poison subsequent lookups', () => {
    const pack = packTemplate([
      { path: '/', dir: true, times: TIMES },
      {
        path: '/mod.js',
        dir: false,
        bytes: enc.encode('module.exports = 1;'),
        times: TIMES,
        analysis: {
          syntax: 'cjs',
          cjs: {
            helpers: ['__h0', '__h1'],
            edits: [
              { start: 0, end: 4, text: 'x' },
              { start: 5, end: 9, open: '(', close: ')', value: true },
            ],
          },
        },
      },
    ]);
    const index = templateIndex(pack);
    const bytes = index.get('/mod.js')!.bytes;
    const first = index.analysis(bytes)!;

    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.cjs)).toBe(true);
    expect(Object.isFrozen(first.cjs?.helpers)).toBe(true);
    expect(Object.isFrozen(first.cjs?.edits)).toBe(true);
    expect(Object.isFrozen(first.cjs?.edits?.[0])).toBe(true);
    expect(Object.isFrozen(first.cjs?.edits?.[1])).toBe(true);

    expect(() => {
      (first as { syntax?: string }).syntax = 'esm';
    }).toThrow(TypeError);
    expect(() => {
      (first.cjs!.helpers as unknown as string[]).push('poison');
    }).toThrow(TypeError);
    expect(() => {
      (first.cjs!.edits as unknown[]).push({ start: 99, end: 100, text: 'bad' });
    }).toThrow(TypeError);
    expect(() => {
      (first.cjs!.edits![0] as { text: string }).text = 'poisoned';
    }).toThrow(TypeError);

    const second = index.analysis(bytes)!;
    expect(second).toBe(first);
    expect(second.syntax).toBe('cjs');
    expect(second.cjs?.helpers).toEqual(['__h0', '__h1']);
    expect(second.cjs?.edits).toHaveLength(2);
  });

  it('decodes readUtf16 accurately across exact 4096-unit chunk boundaries and split surrogate pairs', () => {
    const encodeUtf16Le = (s: string): DataView => {
      const buf = new ArrayBuffer(s.length * 2);
      const dv = new DataView(buf);
      for (let i = 0; i < s.length; i++) dv.setUint16(i * 2, s.charCodeAt(i), true);
      return dv;
    };
    const cases = [
      '',
      'a',
      'x'.repeat(4095),
      'x'.repeat(4096),
      'x'.repeat(4097),
      // Surrogate pair '😀' (2 UTF-16 code units) straddling units 4095 and 4096
      `${'a'.repeat(4095)}😀${'b'.repeat(4094)}🚀${'c'.repeat(10)}`,
      'λ'.repeat(12_345),
    ];
    for (const expected of cases) {
      const dv = encodeUtf16Le(expected);
      expect(readUtf16(dv, 0, expected.length)).toBe(expected);
    }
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

  it('decodeEsmPlanBytes matches decodeEsmPlanRecord, deep-freezes, and resists prototype pollution', () => {
    const source = [
      "import { a, b as c } from './dep.mjs';",
      "import * as ns from './ns.mjs';",
      "export { x as y } from './re.mjs';",
      "export * as starNs from './star-ns.mjs';",
      "export * from './star.mjs';",
      'export let live = a() + c;',
      'export const fn = new Function("return 1");',
      'export const res = await Promise.resolve(ns.val);',
      'export function bump() { live += 1; return live; }',
      'export const uni_日本語 = "🚀";',
    ].join('\n');
    const bytes = enc.encode(source);
    const planBytes = planEsmModule(bytes, true);
    expect(planBytes).toBeDefined();
    // Ensure the 5-element `[start, end, text, read, call]` replacement tuple is actually exercised.
    const expected = decodeEsmPlanRecord(new TextDecoder().decode(planBytes))!;
    expect(
      expected.plan.producers.some((edits) =>
        edits.some((e) => 'call' in e && typeof e.call === 'number'),
      ),
    ).toBe(true);
    const pack = packTemplate([
      { path: '/', dir: true, times: TIMES },
      { path: '/mod.mjs', dir: false, bytes, times: TIMES, esmPlanBytes: planBytes },
    ]);
    const index = templateIndex(pack);
    const tplBytes = index.get('/mod.mjs')!.bytes;

    const poison = () => {
      throw new Error('replaced intrinsic ran');
    };
    const origFromCharCode = String.fromCharCode;
    const origJsonParse = JSON.parse;
    const origWmGet = WeakMap.prototype.get;
    const origSetAdd = Set.prototype.add;
    const origArrPush = Array.prototype.push;
    const origArrIter = Array.prototype[Symbol.iterator];
    const origArr0 = Object.getOwnPropertyDescriptor(Array.prototype, 0);
    const origLen = Array.prototype.length;
    const objProto = Object.prototype as Record<string, unknown>;
    let packedPlanBytes: Uint8Array | undefined;
    let got: ReturnType<typeof decodeEsmPlanBytes> = null;
    try {
      String.fromCharCode = poison;
      JSON.parse = poison;
      WeakMap.prototype.get = poison;
      Set.prototype.add = poison;
      Array.prototype.push = poison;
      Array.prototype[Symbol.iterator] = poison;
      Object.defineProperty(Array.prototype, 0, {
        configurable: true,
        get: poison,
        set: poison,
      });
      Object.defineProperty(objProto, 'dynamicImport', {
        configurable: true,
        get: poison,
        set: poison,
      });
      Object.defineProperty(objProto, 'open', {
        configurable: true,
        get: poison,
        set: poison,
      });
      packedPlanBytes = index.esmPlanBytes(tplBytes);
      if (packedPlanBytes !== undefined) got = decodeEsmPlanBytes(packedPlanBytes);
    } finally {
      String.fromCharCode = origFromCharCode;
      JSON.parse = origJsonParse;
      WeakMap.prototype.get = origWmGet;
      Set.prototype.add = origSetAdd;
      Array.prototype.push = origArrPush;
      Array.prototype[Symbol.iterator] = origArrIter;
      if (origArr0) Object.defineProperty(Array.prototype, 0, origArr0);
      else Reflect.deleteProperty(Array.prototype, 0);
      Array.prototype.length = origLen;
      Reflect.deleteProperty(objProto, 'dynamicImport');
      Reflect.deleteProperty(objProto, 'open');
    }

    expect(packedPlanBytes).toBeDefined();
    expect(got).not.toBeNull();
    expect(Object.isFrozen(got)).toBe(true);
    expect(Object.isFrozen(got?.plan)).toBe(true);
    expect(Object.isFrozen(got?.plan.producers)).toBe(true);
    expect(Object.isFrozen(got?.plan.helpers)).toBe(true);
    expect(Object.getPrototypeOf(got)).toBeNull();
    expect(Object.getPrototypeOf(got?.plan)).toBeNull();
    expect(Object.getPrototypeOf(got?.plan.helpers)).toBeNull();
    expect(got?.functionHelper).toBe(expected.functionHelper);
    expect(got?.plan.staticImports).toEqual(expected.plan.staticImports);
    expect(got?.plan.hasTopLevelAwait).toBe(expected.plan.hasTopLevelAwait);
    expect(got?.plan.instantiationBody).toBe(expected.plan.instantiationBody);
    expect(got?.plan.needsGeneratorInstantiation).toBe(expected.plan.needsGeneratorInstantiation);
    expect([...(got?.plan.linkedExports.explicitNames ?? [])]).toEqual([
      ...expected.plan.linkedExports.explicitNames,
    ]);
    expect({ ...got?.plan.helpers }).toEqual(expected.plan.helpers);
    expect(got?.plan.producers.map((p) => p.map((e) => ({ ...e })))).toEqual(
      expected.plan.producers,
    );

    // Malformed payloads return null cleanly without throwing.
    expect(decodeEsmPlanBytes(enc.encode('not json'))).toBeNull();
    expect(decodeEsmPlanBytes(enc.encode('[]'))).toBeNull();
    expect(decodeEsmPlanBytes(enc.encode('[1,2,3,4,5,6,7,8,9]'))).toBeNull();
  });

  it('rejects invalid UTF-8 bytes in plan strings instead of substituting U+FFFD', () => {
    const planBytes = planEsmModule(enc.encode("export const tag = 'hello';\n"), true)!;
    // Splice an invalid UTF-8 lead byte (0xff) inside an encoded JSON string value.
    const needle = enc.encode('__import');
    const at = planBytes.findIndex((_, i) => needle.every((b, j) => planBytes[i + j] === b));
    expect(at).toBeGreaterThan(-1);
    const corrupt = new Uint8Array(planBytes);
    corrupt[at] = 0xff;
    expect(decodeEsmPlanBytes(corrupt)).toBeNull();
  });

  it('returns null without triggering polluted Array.prototype getters on short malformed edit tuples', () => {
    const poison = () => {
      throw new Error('Array.prototype index getter ran');
    };
    const orig0 = Object.getOwnPropertyDescriptor(Array.prototype, 0);
    const orig1 = Object.getOwnPropertyDescriptor(Array.prototype, 1);
    const orig2 = Object.getOwnPropertyDescriptor(Array.prototype, 2);
    const shortTuples = [
      '[[[[]],[],[],[],[]],[],false,[[],[],[],[],[],[]],"",false,["a","b","c","d","e","f","g","h","i","j","k","l"],"fn",[]]',
      '[[[[0]],[],[],[],[]],[],false,[[],[],[],[],[],[]],"",false,["a","b","c","d","e","f","g","h","i","j","k","l"],"fn",[]]',
      '[[[[0,1]],[],[],[],[]],[],false,[[],[],[],[],[],[]],"",false,["a","b","c","d","e","f","g","h","i","j","k","l"],"fn",[]]',
    ];
    try {
      for (const idx of [0, 1, 2]) {
        Object.defineProperty(Array.prototype, idx, {
          configurable: true,
          get: poison,
          set: poison,
        });
      }
      for (const raw of shortTuples) {
        expect(decodeEsmPlanBytes(enc.encode(raw))).toBeNull();
      }
    } finally {
      for (const [idx, orig] of [
        [0, orig0],
        [1, orig1],
        [2, orig2],
      ] as const) {
        if (orig) Object.defineProperty(Array.prototype, idx, orig);
        else Reflect.deleteProperty(Array.prototype, idx);
      }
    }
  });
});
