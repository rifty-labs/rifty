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
    const source = [
      'const __rifty\\u0044ynamicImport = 1;',
      'const __rifty\\u0047lobalKey = 2;',
      'const \\u0024r000000 = 3;',
    ].join('\n');

    const rootRun = countUnicodeEscapeDecodes(() => cjsHelperNames(source, false));
    expect(rootRun.decodes).toBe(1);
    expect(rootRun.result[0]).toBe('__riftyDynamicImport1');
    expect(rootRun.result[1]).toBe('$r000001');
    expect(rootRun.result[2]).toBe('__riftyGlobalKey1');

    const childRun = countUnicodeEscapeDecodes(() => cjsHelperNames(source, true));
    expect(childRun.decodes).toBe(1);
    expect(childRun.result).toEqual([
      '__riftyDynamicImport1',
      '$r000001',
      '$r000000000000',
      'Function',
    ]);
  });

  it('reserves each same-width helper for subsequent calls', () => {
    const names = createSourceHelperNames('');
    expect([names.sameLength(8), names.sameLength(8)]).toEqual(['$r000000', '$r000001']);
  });

  it('decodes once for ESM guard helpers plus once for transformEsm during module load', () => {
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
      'export const __rifty\\u0047lobalKey = 11;',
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

    expect(decodes).toBe(2);
    expect(result.__riftyGlobalKey).toBe(11);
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

    const cjs = countUnicodeEscapeDecodes(() => cjsHelperNames('module.exports = 1;', false));
    expect(cjs.decodes).toBe(0);
  });
});
