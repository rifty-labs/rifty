import { execFileSync } from 'node:child_process';
import { compileFunction } from 'node:vm';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { Parser } from 'acorn';
import { describe, expect, it, vi } from 'vitest';
import { detectJavaScriptKind } from './resolver-profile.ts';
import { createResolver } from './resolver.ts';

function setup(files: Readonly<Record<string, string>>): ReturnType<typeof createResolver> {
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  return createResolver(vfs);
}

describe('Node 24 require resolution profile', () => {
  it('falls back only to .js/.json/.node and their directory indexes', () => {
    const resolver = setup({
      '/app/js.js': '',
      '/app/data.json': '{}',
      '/app/native.node': '',
      '/app/esm.mjs': 'export const value = 1;',
      '/app/cjs.cjs': 'module.exports = 1;',
      '/app/typed.ts': 'export const value: number = 1;',
      '/app/view.tsx': 'export const view = <div />;',
      '/app/js-dir/index.js': '',
      '/app/json-dir/index.json': '{}',
      '/app/node-dir/index.node': '',
      '/app/esm-dir/index.mjs': 'export const value = 1;',
      '/app/cjs-dir/index.cjs': 'module.exports = 1;',
      '/app/ts-dir/index.ts': 'export const value: number = 1;',
      '/app/tsx-dir/index.tsx': 'export const view = <div />;',
    });
    const opts = { fromFile: '/app/entry.cjs', esm: false } as const;

    expect(resolver.resolve('./js', opts).id).toBe('/app/js.js');
    expect(resolver.resolve('./data', opts).id).toBe('/app/data.json');
    expect(resolver.resolve('./native', opts).id).toBe('/app/native.node');
    expect(resolver.resolve('./js-dir', opts).id).toBe('/app/js-dir/index.js');
    expect(resolver.resolve('./json-dir', opts).id).toBe('/app/json-dir/index.json');
    expect(resolver.resolve('./node-dir', opts).id).toBe('/app/node-dir/index.node');

    for (const specifier of [
      './esm',
      './cjs',
      './typed',
      './view',
      './esm-dir',
      './cjs-dir',
      './ts-dir',
      './tsx-dir',
    ]) {
      expect(() => resolver.resolve(specifier, opts)).toThrow(/Cannot find module/);
    }

    // The narrow fallback does not ban an explicitly named ESM/CJS file.
    expect(resolver.resolve('./esm.mjs', opts)).toMatchObject({
      id: '/app/esm.mjs',
      kind: 'esm',
    });
    expect(resolver.resolve('./cjs.cjs', opts)).toMatchObject({
      id: '/app/cjs.cjs',
      kind: 'cjs',
    });
  });

  it('keeps the import fallback separate from require fallback', () => {
    const resolver = setup({
      '/app/esm.mjs': '',
      '/app/cjs.cjs': '',
      '/app/typed.ts': '',
      '/app/view.tsx': '',
      '/app/typed-dir/index.ts': '',
    });
    const opts = { fromFile: '/app/entry.mjs', esm: true } as const;

    expect(resolver.resolve('./esm', opts).id).toBe('/app/esm.mjs');
    expect(resolver.resolve('./cjs', opts).id).toBe('/app/cjs.cjs');
    // TypeScript is imported by its whole name, as in Node (ADR-0680).
    for (const id of ['./typed', './view', './typed-dir'])
      expect(() => resolver.resolve(id, opts)).toThrow(/imported from \/app\/entry\.mjs$/);
  });

  it('ignores package.json module for require and retains the existing import behavior', () => {
    const resolver = setup({
      '/app/node_modules/module-only/package.json': JSON.stringify({
        type: 'module',
        module: './entry.mjs',
      }),
      '/app/node_modules/module-only/entry.mjs': 'export const value = 1;',
      '/app/node_modules/main-extensionless/package.json': JSON.stringify({
        type: 'module',
        main: './entry',
      }),
      '/app/node_modules/main-extensionless/entry.mjs': 'export const value = 2;',
    });

    expect(() =>
      resolver.resolve('module-only', { fromFile: '/app/entry.cjs', esm: false }),
    ).toThrow(/Cannot find module/);
    expect(resolver.resolve('module-only', { fromFile: '/app/entry.mjs', esm: true }).id).toBe(
      '/app/node_modules/module-only/entry.mjs',
    );
    expect(() =>
      resolver.resolve('main-extensionless', { fromFile: '/app/entry.cjs', esm: false }),
    ).toThrow(/Cannot find module/);
  });
});

describe('Node 24 module-sync conditions', () => {
  const files = {
    '/app/node_modules/sync-first/package.json': JSON.stringify({
      exports: { 'module-sync': './sync.js', default: './default.js' },
    }),
    '/app/node_modules/sync-first/sync.js': '',
    '/app/node_modules/sync-first/default.js': '',
    '/app/node_modules/default-first/package.json': JSON.stringify({
      exports: { default: './default.js', 'module-sync': './sync.js' },
    }),
    '/app/node_modules/default-first/default.js': '',
    '/app/node_modules/default-first/sync.js': '',
    '/app/node_modules/mode-split/package.json': JSON.stringify({
      exports: {
        import: './import.js',
        require: './require.js',
        'module-sync': './sync.js',
        default: './default.js',
      },
    }),
    '/app/node_modules/mode-split/import.js': '',
    '/app/node_modules/mode-split/require.js': '',
    '/app/node_modules/mode-split/sync.js': '',
    '/app/node_modules/mode-split/default.js': '',
    '/scope/package.json': JSON.stringify({
      imports: {
        '#choice': { 'module-sync': './sync.js', default: './default.js' },
        '#ordered': { default: './default.js', 'module-sync': './sync.js' },
      },
    }),
    '/scope/sync.js': '',
    '/scope/default.js': '',
  } as const;

  it('activates module-sync for import and require while preserving key order', () => {
    const resolver = setup(files);
    const required = { fromFile: '/app/entry.cjs', esm: false } as const;
    const imported = { fromFile: '/app/entry.mjs', esm: true } as const;

    expect(resolver.resolve('sync-first', required).id).toMatch(/\/sync\.js$/);
    expect(resolver.resolve('sync-first', imported).id).toMatch(/\/sync\.js$/);
    expect(resolver.resolve('default-first', required).id).toMatch(/\/default\.js$/);
    expect(resolver.resolve('default-first', imported).id).toMatch(/\/default\.js$/);
    expect(resolver.resolve('mode-split', required).id).toMatch(/\/require\.js$/);
    expect(resolver.resolve('mode-split', imported).id).toMatch(/\/import\.js$/);
  });

  it('uses the same ordered condition walker for package imports', () => {
    const resolver = setup(files);

    for (const esm of [false, true]) {
      expect(resolver.resolve('#choice', { fromFile: '/scope/entry.js', esm }).id).toBe(
        '/scope/sync.js',
      );
      expect(resolver.resolve('#ordered', { fromFile: '/scope/entry.js', esm }).id).toBe(
        '/scope/default.js',
      );
    }
  });
});

describe('package target exact resolution', () => {
  it('does not apply legacy suffix fallback to package imports targets', () => {
    const resolver = setup({
      '/scope/package.json': JSON.stringify({
        imports: {
          '#extensionless': './target',
          '#explicit': './target.js',
        },
      }),
      '/scope/target.js': 'module.exports = 1;',
    });

    for (const esm of [false, true]) {
      expect(() =>
        resolver.resolve('#extensionless', { fromFile: '/scope/entry.js', esm }),
      ).toThrow(
        esm ? /Cannot find module '\/scope\/target' imported/ : /Cannot find package import/,
      );
      expect(resolver.resolve('#explicit', { fromFile: '/scope/entry.js', esm }).id).toBe(
        '/scope/target.js',
      );
    }
  });
});

describe('Node 24 ambiguous .js syntax detection', () => {
  it('lets an explicit package type win', () => {
    const resolver = setup({
      '/module/package.json': '{"type":"module"}',
      '/module/value.js': 'module.exports = 1;',
      '/commonjs/package.json': '{"type":"commonjs"}',
      '/commonjs/value.js': 'export const value = 1;',
    });

    expect(resolver.resolve('./value.js', { fromFile: '/module/entry.js', esm: false }).kind).toBe(
      'esm',
    );
    expect(
      resolver.resolve('./value.js', { fromFile: '/commonjs/entry.js', esm: false }).kind,
    ).toBe('cjs');
  });

  it('prefers CommonJS when its real wrapper parses, otherwise accepts ESM syntax', () => {
    const resolver = setup({
      '/app/plain.js': 'const value = 1;',
      '/app/commonjs.js': 'module.exports = 1;',
      '/app/module.js': 'export const value = 1;',
      '/app/wrapper-collision.js': 'const require = 1;',
      '/app/invalid.js': 'export const = ;',
      '/app/shebang.js': '#!/usr/bin/env node\nexport const value = 1;',
    });
    const opts = { fromFile: '/app/entry.cjs', esm: false } as const;

    expect(resolver.resolve('./plain.js', opts).kind).toBe('cjs');
    expect(resolver.resolve('./commonjs.js', opts).kind).toBe('cjs');
    expect(resolver.resolve('./module.js', opts).kind).toBe('esm');
    expect(resolver.resolve('./wrapper-collision.js', opts).kind).toBe('esm');
    expect(resolver.resolve('./invalid.js', opts).kind).toBe('cjs');
    expect(resolver.resolve('./shebang.js', opts).kind).toBe('esm');
  });

  it('classifies CommonJS with zero acorn parses and ESM/invalid files with one acorn parse', () => {
    const resolver = setup({
      '/app/cjs.js': 'module.exports = function add(a, b) { return a + b; };\n',
      '/app/top-return.js': 'return 1;\n',
      '/app/new-target.js': 'const t = new.target;\n',
      '/app/html-comment.js': '--> legacy\nconst x = 1;\n',
      '/app/dynamic-import.js': 'const p = import("./cjs.js");\n',
      '/app/hashbang-cjs.js': '#!/usr/bin/env node\nmodule.exports = 1;\n',
      '/app/esm.js': 'export const value = 1;\n',
      '/app/redeclare-require.js': 'const require = 1;\n',
      '/app/syntax-error.js': 'const = ;\n',
    });
    const opts = { fromFile: '/app/entry.cjs', esm: false } as const;
    const parseSpy = vi.spyOn(Parser.prototype, 'parse');
    try {
      expect(resolver.resolve('./cjs.js', opts).kind).toBe('cjs');
      expect(resolver.resolve('./top-return.js', opts).kind).toBe('cjs');
      expect(resolver.resolve('./new-target.js', opts).kind).toBe('cjs');
      expect(resolver.resolve('./html-comment.js', opts).kind).toBe('cjs');
      expect(resolver.resolve('./dynamic-import.js', opts).kind).toBe('cjs');
      expect(resolver.resolve('./hashbang-cjs.js', opts).kind).toBe('cjs');
      expect(parseSpy).toHaveBeenCalledTimes(0);

      expect(resolver.resolve('./esm.js', opts).kind).toBe('esm');
      expect(parseSpy).toHaveBeenCalledTimes(1);

      expect(resolver.resolve('./redeclare-require.js', opts).kind).toBe('esm');
      expect(parseSpy).toHaveBeenCalledTimes(2);

      expect(resolver.resolve('./syntax-error.js', opts).kind).toBe('cjs');
      expect(parseSpy).toHaveBeenCalledTimes(3);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it(
    'still detects format when the engine disallows string compilation',
    { timeout: 30_000 },
    () => {
      const profile = new URL('./resolver-profile.ts', import.meta.url).href;
      const kinds = execFileSync(
        process.execPath,
        [
          '--disallow-code-generation-from-strings',
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          `
          import { detectJavaScriptKind } from ${JSON.stringify(profile)};
          const sources = ['module.exports = 42;', 'return 1;', 'const require = 1;', 'export {}'];
          console.log(sources.map(s => detectJavaScriptKind(undefined, s, true)).join(','));
        `,
        ],
        { encoding: 'utf8' },
      );
      expect(kinds.trim()).toBe('cjs,cjs,esm,esm');
    },
  );

  it('releases distinct equal-length CommonJS sources after detection', { timeout: 30_000 }, () => {
    // V8's eval cache can keep even discarded Functions alive across full GCs.
    const profile = new URL('./resolver-profile.ts', import.meta.url).href;
    const retained = execFileSync(
      process.execPath,
      [
        '--expose-gc',
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        `
          import { detectJavaScriptKind } from ${JSON.stringify(profile)};
          function heap() {
            global.gc();
            global.gc();
            return process.memoryUsage().heapUsed;
          }
          const before = heap();
          for (let i = 100; i < 132; i++) {
            const source = 'module.exports = ' + i + '; //' + 'x'.repeat(1024 * 1024);
            if (detectJavaScriptKind(undefined, source, true) !== 'cjs') throw Error('expected CJS');
          }
          console.log(heap() - before);
        `,
      ],
      { encoding: 'utf8' },
    );
    expect(Number(retained)).toBeLessThan(8 * 1024 * 1024);
  });

  it('preserves the CommonJS compile verdict at end of input', () => {
    const params = ['exports', 'require', 'module', '__filename', '__dirname'];
    const parseSpy = vi.spyOn(Parser, 'parse');
    try {
      for (const source of [
        'const x = 1 // eof',
        '<!-- eof',
        '`open',
        '`open${',
        '/re/',
        '/re',
        'return',
        '{',
        'if (true)',
        'label:',
      ]) {
        let compiles = true;
        try {
          compileFunction(source, params);
        } catch {
          compiles = false;
        }
        parseSpy.mockClear();
        detectJavaScriptKind(undefined, source, true);
        expect(parseSpy, source).toHaveBeenCalledTimes(compiles ? 0 : 1);
      }
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('matches live Node 24 verdicts across hashbang, return, await, new.target, HTML comments, redeclared bindings, import.meta, dynamic import, and syntax errors', () => {
    const pad = '  var _pad = 0;\n'.repeat(1000);
    const cases: readonly (readonly [string, string, 'cjs' | 'esm'])[] = [
      ['hashbang-cjs', '#!/usr/bin/env node\nmodule.exports = 42;\n', 'cjs'],
      ['hashbang-esm', '#!/usr/bin/env node\nexport const x = 42;\n', 'esm'],
      ['hashbang-cr-cjs', '#!/usr/bin/env node\rmodule.exports = 1;', 'cjs'],
      ['hashbang-cr-esm', '#!/usr/bin/env node\rexport const x = 1;', 'esm'],
      ['hashbang-ps-esm', '#!/usr/bin/env node\u2029export const x = 1;', 'esm'],
      ['hashbang-ls-esm', '#!/usr/bin/env node\u2028export const x = 1;', 'esm'],
      ['hashbang-eof', '#!/usr/bin/env node', 'cjs'],
      ['bom-hashbang-cjs', '\uFEFF#!/usr/bin/env node\nmodule.exports = 42;\n', 'cjs'],
      ['bom-hashbang-esm', '\uFEFF#!/usr/bin/env node\nexport const x = 42;\n', 'cjs'],
      ['top-return', 'return 1;\n', 'cjs'],
      ['top-await', 'await Promise.resolve(1);\n', 'esm'],
      ['top-await-ident', 'const await = 1;\n', 'cjs'],
      ['async-await', 'async function f() { await 1; }\n', 'cjs'],
      ['new-target', 'const t = new.target;\n', 'cjs'],
      ['html-open-line1', '<!-- comment\nconst x = 1;\n', 'cjs'],
      ['html-close-line1', '--> comment\nconst x = 1;\n', 'cjs'],
      ['html-close-leading-ws', '  /* c */ --> comment\nconst x = 1;\n', 'cjs'],
      ['html-open-mid', 'const x = 1;\n<!-- comment\n', 'cjs'],
      ['html-close-mid', 'const x = 1;\n--> comment\n', 'cjs'],
      ['redeclare-require-const', 'const require = 1;\n', 'esm'],
      ['redeclare-module-const', 'const module = 1;\n', 'esm'],
      ['redeclare-exports-let', 'let exports = 1;\n', 'esm'],
      ['redeclare-filename-const', 'const __filename = 1;\n', 'esm'],
      ['redeclare-dirname-const', 'const __dirname = 1;\n', 'esm'],
      ['redeclare-require-class', 'class require {}\n', 'esm'],
      ['redeclare-require-var', 'var require = 1;\n', 'cjs'],
      ['redeclare-require-fn', 'function require() {}\n', 'cjs'],
      ['nested-const-require', 'function f() { const require = 1; }\n', 'cjs'],
      ['import-meta-top', 'const u = import.meta.url;\n', 'esm'],
      [
        'import-meta-deep-fn',
        `function outer() {\n${pad}  function inner() { return import.meta.url; }\n}\n`,
        'esm',
      ],
      ['dynamic-import', 'const p = import("node:fs");\n', 'cjs'],
      ['trailing-line-comment', 'const x = 1; // eof', 'cjs'],
      ['syntax-error-both', 'const = ;\n', 'cjs'],
      ['syntax-error-unclosed', 'function (\n', 'cjs'],
      ['valid-body', 'globalThis.__riftyDetectEscape = 1;', 'cjs'],
      ['wrapper-escape', '}); globalThis.__riftyDetectEscape = 1; (function () {', 'cjs'],
    ];

    Reflect.deleteProperty(globalThis, '__riftyDetectEscape');
    try {
      for (const [name, source, expected] of cases) {
        expect(detectJavaScriptKind(undefined, source, true), name).toBe(expected);
      }
      expect(Reflect.get(globalThis, '__riftyDetectEscape')).toBeUndefined();
    } finally {
      Reflect.deleteProperty(globalThis, '__riftyDetectEscape');
    }
  });

  it('ignores guest-patched Function and polluted prototypes during detection', () => {
    const parseSpy = vi.spyOn(Parser, 'parse');
    const origFunction = globalThis.Function;
    const origSlice = String.prototype.slice;
    const origCharCodeAt = String.prototype.charCodeAt;
    const origReplace = String.prototype.replace;
    const origArrayIter = Array.prototype[Symbol.iterator];
    const objProto = Object.prototype as Record<PropertyKey, unknown>;

    let cjsParses = 0;
    let cjsResults: readonly ('cjs' | 'esm')[] = [];
    let esmResults: readonly ('cjs' | 'esm')[] = [];
    try {
      globalThis.Function = (() => {
        throw new Error('guest patched globalThis.Function');
      }) as unknown as FunctionConstructor;
      Array.prototype[Symbol.iterator] = () => {
        throw new Error('guest patched Array.prototype[Symbol.iterator]');
      };
      objProto.allowHashBang = false;
      objProto.allowReturnOutsideFunction = true;
      objProto.onToken = () => {
        throw new Error('guest polluted Object.prototype.onToken');
      };
      objProto[0] = '#';
      objProto[1] = '!';

      // ESM fallback (acorn) must still work with patched Function, Array iterator, and polluted Object.prototype.
      esmResults = [
        detectJavaScriptKind(undefined, 'export const x = 1;\n', true),
        detectJavaScriptKind(undefined, '#!/usr/bin/env node\nexport const x = 1;\n', true),
        detectJavaScriptKind(undefined, 'const require = 1;\n', true),
        detectJavaScriptKind(undefined, 'const u = import.meta.url;\n', true),
        detectJavaScriptKind(undefined, 'const = ;\n', true),
      ];

      parseSpy.mockClear();
      // CJS fast path must additionally stay immune to String.prototype tampering.
      String.prototype.slice = () => {
        throw new Error('guest patched String.prototype.slice');
      };
      String.prototype.charCodeAt = () => {
        throw new Error('guest patched String.prototype.charCodeAt');
      };
      String.prototype.replace = () => {
        throw new Error('guest patched String.prototype.replace');
      };

      Object.defineProperty(String.prototype, '0', {
        configurable: true,
        get() {
          throw new Error('guest patched empty string index');
        },
      });
      cjsResults = [
        detectJavaScriptKind(undefined, 'module.exports = 1;\n', true),
        detectJavaScriptKind(undefined, '#!/usr/bin/env node\nmodule.exports = 1;\n', true),
        detectJavaScriptKind(undefined, 'return 1;\n', true),
        detectJavaScriptKind(undefined, '--> legacy\nconst x = 1;\n', true),
        detectJavaScriptKind(undefined, '', true),
      ];
      cjsParses = parseSpy.mock.calls.length;
    } finally {
      globalThis.Function = origFunction;
      Reflect.deleteProperty(String.prototype, '0');
      String.prototype.slice = origSlice;
      String.prototype.charCodeAt = origCharCodeAt;
      String.prototype.replace = origReplace;
      Array.prototype[Symbol.iterator] = origArrayIter;
      Reflect.deleteProperty(objProto, 'allowHashBang');
      Reflect.deleteProperty(objProto, 'allowReturnOutsideFunction');
      Reflect.deleteProperty(objProto, 'onToken');
      Reflect.deleteProperty(objProto, 0);
      Reflect.deleteProperty(objProto, 1);
      parseSpy.mockRestore();
    }

    expect(esmResults).toEqual(['esm', 'esm', 'esm', 'esm', 'cjs']);
    expect(cjsParses).toBe(0);
    expect(cjsResults).toEqual(['cjs', 'cjs', 'cjs', 'cjs', 'cjs']);
  });
});
