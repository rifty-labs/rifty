import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { cjsHelperNames, createSourceHelperNames } from './cjs-source-rewrite.ts';
import { transformEsm } from './esm-ast.ts';
import { createModuleLoader } from './loader.ts';

function countUnicodeEscapeDecodes<T>(run: () => T): { result: T; decodes: number } {
  let decodes = 0;
  const original = String.prototype.replace;
  String.prototype.replace = function (
    this: string,
    searchValue: unknown,
    replaceValue: unknown,
  ): string {
    if (searchValue instanceof RegExp && searchValue.source.includes('\\\\u')) {
      decodes += 1;
    }
    return Reflect.apply(original, this, [searchValue, replaceValue]) as string;
  } as typeof String.prototype.replace;
  try {
    return { result: run(), decodes };
  } finally {
    String.prototype.replace = original;
  }
}

describe('module-loader helper name Unicode escape decoding', () => {
  it('decodes once per transformEsm call regardless of import count and avoids escaped collisions', () => {
    const imports = Array.from({ length: 20 }, (_, i) => `import { v${i} } from './d${i}.mjs';`);
    const source = [
      ...imports,
      'const __\\u0069mport = 1;',
      'const __\\u006d0 = 2;',
      `export const total = ${Array.from({ length: 20 }, (_, i) => `v${i}`).join(' + ')};`,
      'export default class {}',
    ].join('\n');

    const { result, decodes } = countUnicodeEscapeDecodes(() =>
      transformEsm(source, '/work/many-imports.mjs'),
    );

    expect(decodes).toBe(1);
    expect(result.helpers.dynamicImport).toBe('__import1');
    expect(result.instantiationBody).toContain('const __m01 =');
    expect(result.instantiationBody).toContain('const __m1 =');
  });

  it('decodes once per cjsHelperNames call and avoids escaped collisions', () => {
    const source = ['const __rifty\\u0044ynamicImport = 1;', 'const \\u0024r000000 = 3;'].join(
      '\n',
    );

    const { result, decodes } = countUnicodeEscapeDecodes(() => cjsHelperNames(source));
    expect(decodes).toBe(1);
    expect(result).toEqual(['__riftyDynamicImport1', '$r000001']);
  });

  it('reserves each same-width helper for subsequent calls', () => {
    const names = createSourceHelperNames('');
    expect([names.sameLength(8), names.sameLength(8)]).toEqual(['$r000000', '$r000001']);
  });

  it('decodes once across the shared ESM Function routing and transform during module load', () => {
    const vfs = new MemoryFsSync();
    const files: Record<string, string> = {
      '/work/package.json': JSON.stringify({ type: 'module' }),
    };
    const imports: string[] = [];
    for (let i = 0; i < 20; i++) {
      files[`/work/d${i}.mjs`] = `export const v${i} = ${i};\n`;
      imports.push(`import { v${i} } from './d${i}.mjs';`);
    }
    files['/work/entry.mjs'] = [
      ...imports,
      'export const __rifty\\u0044ynamicImport = 11;',
      'export const \\u0024r000000 = 22;',
      'export const runFn = () => new Function("return 42")();',
      'export const writeGlobal = (k) => { globalThis[k] = 1; };',
      `export const sum = ${Array.from({ length: 20 }, (_, i) => `v${i}`).join(' + ')};`,
    ].join('\n');
    vfs.loadFixture(files);

    const loader = createModuleLoader(vfs, { cwd: '/work' });
    const { result, decodes } = countUnicodeEscapeDecodes(
      () => loader.require('/work/entry.mjs', '/work/__caller__.cjs') as Record<string, unknown>,
    );

    expect(decodes).toBe(1);
    expect(result.__riftyDynamicImport).toBe(11);
    expect(result.$r000000).toBe(22);
    expect((result.runFn as () => number)()).toBe(42);
    const key = Symbol('global write');
    try {
      (result.writeGlobal as (key: symbol) => void)(key);
      expect(Reflect.get(globalThis, key)).toBe(1);
    } finally {
      Reflect.deleteProperty(globalThis, key);
    }
    expect(result.sum).toBe(190);
  });

  it('does not run regex decode when source has no unicode escapes', () => {
    const source = [
      "import { a } from './a.mjs';",
      "import { b } from './b.mjs';",
      'export const total = a + b;',
    ].join('\n');

    const esm = countUnicodeEscapeDecodes(() => transformEsm(source, '/work/plain.mjs'));
    expect(esm.decodes).toBe(0);

    const cjs = countUnicodeEscapeDecodes(() => cjsHelperNames('module.exports = 1;'));
    expect(cjs.decodes).toBe(0);
  });

  it('keeps digit-tail lookup independent of guest collection and string methods', () => {
    const fail = () => {
      throw new Error('guest intrinsic');
    };
    const methods = [
      [Map.prototype, 'get'],
      [Map.prototype, 'set'],
      [Set.prototype, Symbol.iterator],
      [Array.prototype, 'sort'],
      [String.prototype, 'indexOf'],
      [String.prototype, 'charCodeAt'],
      [String.prototype, 'slice'],
      [String.prototype, 'startsWith'],
    ] as const;
    for (const [proto, key] of methods) {
      const original = Reflect.get(proto, key);
      let picked: string;
      try {
        Reflect.set(proto, key, fail);
        const names = createSourceHelperNames('aaa9 aaa01 aa02 aa01');
        names.unique('aa0');
        picked = names.unique('aa0');
      } finally {
        Reflect.set(proto, key, original);
      }
      expect(picked, String(key)).toBe('aa04');
    }
  });

  it('indexes numbered helper prefixes instead of scanning the full source per import and handles adversarial names', () => {
    const countFullIncludes = (source: string) => {
      let scans = 0;
      const original = String.prototype.includes;
      String.prototype.includes = function (
        this: string,
        search: string,
        position?: number,
      ): boolean {
        if (this.length >= source.length - 32 && search !== '\\u') scans += 1;
        return Reflect.apply(original, this, [search, position]) as boolean;
      };
      try {
        return { result: transformEsm(source, '/work/numbered.mjs'), scans };
      } finally {
        String.prototype.includes = original;
      }
    };

    const makeSource = (importCount: number, extraBody = '') => {
      const imports = Array.from(
        { length: importCount },
        (_, i) => `import { v${i} } from './d${i}.mjs';`,
      );
      return [
        ...imports,
        extraBody,
        `export const total = ${Array.from({ length: importCount }, (_, i) => `v${i}`).join(' + ')};`,
      ].join('\n');
    };

    // Absent `__m`: full-source includes count must stay constant regardless of import count.
    const small = countFullIncludes(makeSource(2));
    const large = countFullIncludes(makeSource(40));
    expect(large.scans).toBe(small.scans);

    // Adversarial `__m` digit runs, trailing non-digits, and `\u` escapes must pick exact same names.
    const adversarial = makeSource(
      10,
      [
        'const __m0 = 1;',
        'const __m01 = 2;',
        'const __m012 = 3;',
        'const __m1a = 4;',
        'const __m2_ = 5;',
        'const __\\u006d3 = 6;',
        'const __m\\u0034 = 7;',
        'const __m699 = 8;',
      ].join('\n'),
    );
    const adv = countFullIncludes(adversarial);
    expect(adv.scans).toBe(small.scans);
    expect(adv.result.instantiationBody).toContain('const __m02 =');
    expect(adv.result.instantiationBody).toContain('const __m11 =');
    expect(adv.result.instantiationBody).toContain('const __m21 =');
    expect(adv.result.instantiationBody).toContain('const __m31 =');
    expect(adv.result.instantiationBody).toContain('const __m41 =');
    expect(adv.result.instantiationBody).toContain('const __m5 =');
    // `__m699` starts with `6`, so `__m6` collides as a substring (`source.includes('__m6') === true`).
    expect(adv.result.instantiationBody).toContain('const __m61 =');
  });
});

describe('`import` in a comment of JSDoc', () => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/broken.js': '/** @import X from "x" */\nconst = 1;',
    '/both.js': '/** @import X from "x" */\nmodule.exports = import("./x.mjs");',
    '/x.mjs': 'export default 1;',
  });
  const loader = createModuleLoader(vfs);

  it('has the file parsed by the engine alone: the error is its own', () => {
    expect(() => loader.require('./broken.js', '/main.js')).toThrow("Unexpected token '='");
  });

  it('hides no `import()` beside it', async () => {
    const { default: x } = (await loader.require('./both.js', '/main.js')) as { default: number };
    expect(x).toBe(1);
  });
});
