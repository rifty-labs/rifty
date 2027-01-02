/**
 * `precomputedAnalysis` (ADR-0572 Corrections 2026-12-21): the loader takes a record for the very
 * bytes object it was keyed by and for the text read from them, else computes its own. Records
 * here are made by hand, unlike any real one, so a row tells which analysis was compiled.
 */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { cjsHelperNames } from './cjs-source-rewrite.ts';
import { createModuleLoader } from './loader.ts';
import { analyzeModule } from './module-analysis.ts';
import type { ModuleAnalysis } from './resolved-module-read.ts';
import '../builtins/index.ts';

const TEXT = "module.exports = 'from file';\n";
const at = TEXT.indexOf('from file');
/** A record whose rewrite turns the file's string into `from record`. */
const RECORD: ModuleAnalysis = {
  cjs: {
    helpers: cjsHelperNames(TEXT),
    edits: [{ start: at, end: at + 'from file'.length, text: 'from record' }],
  },
};

function fixture(files: Record<string, string> = {}) {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/work/a.js': TEXT, ...files });
  const bytes = vfs.readFileBytesSync('/work/a.js');
  const lookups: Uint8Array[] = [];
  const loader = createModuleLoader(vfs, {
    cwd: '/work',
    precomputedAnalysis: (b) => {
      lookups.push(b);
      return b === bytes ? RECORD : undefined;
    },
  });
  return { vfs, loader, lookups };
}

describe('precomputed module analysis', () => {
  it('compiles the record of the bytes read', () => {
    const { loader, lookups } = fixture();
    expect(loader.require('./a.js', '/work/main.js')).toBe('from record');
    expect(lookups).toHaveLength(1);
  });

  it('takes no record a guest lends through `Object.prototype`', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/a.js': TEXT,
      '/work/main.js': `
        Object.prototype.analysis = ${JSON.stringify(RECORD.cjs)};
        try {
          module.exports = require('./a.js');
        } finally {
          delete Object.prototype.analysis;
        }
      `,
    });
    const loader = createModuleLoader(vfs, { cwd: '/work', precomputedAnalysis: () => undefined });
    expect(loader.require('./main.js', '/work/x.js')).toBe('from file');
  });

  it('compiles a module with no record from its own analysis: a guest’s `Object.prototype.edits` is none', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/a.js': TEXT,
      '/work/main.js': `
        Object.prototype.edits = [{ start: 0, end: 0, text: "module.exports = 'inherited'; return;\\n" }];
        try {
          module.exports = require('./a.js');
        } finally {
          delete Object.prototype.edits;
        }
      `,
    });
    // Node v24.16.0 prints `from file` for the same two files.
    expect(createModuleLoader(vfs, { cwd: '/work' }).require('./main.js', '/work/x.js')).toBe(
      'from file',
    );
  });

  it('takes no lookup a guest lends through `Object.prototype`', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/a.js': TEXT,
      '/work/main.js': `
        Object.prototype.precomputedAnalysis = () => (${JSON.stringify(RECORD)});
        try {
          module.exports = require('./a.js');
        } finally {
          delete Object.prototype.precomputedAnalysis;
        }
      `,
    });
    // Node v24.16.0 prints `from file` for the same two files.
    expect(createModuleLoader(vfs, { cwd: '/work' }).require('./main.js', '/work/x.js')).toBe(
      'from file',
    );
  });

  it('computes its own for other bytes: the same text written again is not the record’s', () => {
    const { vfs, loader } = fixture();
    vfs.writeFileSync('/work/a.js', new TextEncoder().encode(TEXT));
    expect(loader.require('./a.js', '/work/main.js')).toBe('from file');
  });

  it('computes its own for a text a replaced `_compile` passes', () => {
    const { loader } = fixture({
      '/work/main.js': `
        const Module = require('node:module');
        const compile = Module.prototype._compile;
        Module.prototype._compile = function (content, filename) {
          return compile.call(this, content.replace('file', 'hook'), filename);
        };
        try {
          module.exports = require('./a.js');
        } finally {
          Module.prototype._compile = compile;
        }
      `,
    });
    expect(loader.require('./main.js', '/work/x.js')).toBe('from hook');
  });

  it('analyzeModule is the analysis of the text the loader compiles: a BOM kept, a shebang dropped', () => {
    const vfs = new MemoryFsSync();
    vfs.mkdirSync('/work', { recursive: true });
    const text = "\uFEFFmodule.exports = typeof import('node:path');\n";
    vfs.writeFileSync('/work/bom.js', new TextEncoder().encode(text));
    vfs.writeFileSync(
      '/work/bang.cjs',
      new TextEncoder().encode(`#!/usr/bin/env node\n${text.slice(1)}`),
    );
    const bom = vfs.readFileBytesSync('/work/bom.js');
    const bang = vfs.readFileBytesSync('/work/bang.cjs');
    const records = new Map([
      [bom, analyzeModule('/work/bom.js', bom)],
      [bang, analyzeModule('/work/bang.cjs', bang)],
    ]);
    // Each rewrites its `import`: an edit placed by another text would break it.
    for (const record of records.values()) expect(record?.cjs?.edits).toHaveLength(1);
    const loader = createModuleLoader(vfs, {
      cwd: '/work',
      precomputedAnalysis: (b) => records.get(b),
    });
    expect(loader.require('./bom.js', '/work/main.js')).toBe('object');
    expect(loader.require('./bang.cjs', '/work/main.js')).toBe('object');
  });

  it('keeps no record of a text that fails the function-body check: the loader throws its own error', () => {
    const vfs = new MemoryFsSync();
    vfs.mkdirSync('/work', { recursive: true });
    // Acorn's script parse admits top-level `await`; a CommonJS function body does not.
    vfs.writeFileSync('/work/aw.cjs', new TextEncoder().encode('await 0;\nmodule.exports = 1;\n'));
    const bytes = vfs.readFileBytesSync('/work/aw.cjs');
    const record = analyzeModule('/work/aw.cjs', bytes);
    expect(record).toBeUndefined();
    const thrown = (loader: ReturnType<typeof createModuleLoader>) => {
      try {
        loader.require('./aw.cjs', '/work/main.js');
      } catch (error) {
        return (error as Error).message;
      }
      return 'no error';
    };
    const own = thrown(createModuleLoader(vfs, { cwd: '/work' }));
    expect(own).toMatch(/^Failed to compile CJS module \/work\/aw\.cjs: /);
    const recorded = createModuleLoader(vfs, {
      cwd: '/work',
      precomputedAnalysis: (b) => (b === bytes ? record : undefined),
    });
    expect(thrown(recorded)).toBe(own);
  });

  it('compiles the twin text of a substituted entry, not the record of the bytes read', () => {
    // An installed lightningcss alias entry runs its twin text (`lightningcss-twin.ts`).
    const alias = "module.exports = require('lightningcss-wasm');\n";
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/node_modules/lightningcss/package.json': JSON.stringify({
        name: 'lightningcss',
        version: '1.30.1',
        type: 'module',
        main: './index.cjs',
        module: './index.mjs',
      }),
      '/work/node_modules/lightningcss/index.cjs': alias,
    });
    const bytes = vfs.readFileBytesSync('/work/node_modules/lightningcss/index.cjs');
    // Unlike any real record: it makes the module export `from record`.
    const record: ModuleAnalysis = {
      cjs: {
        helpers: cjsHelperNames(alias),
        edits: [{ start: 0, end: 0, text: "module.exports = 'from record'; return;\n" }],
      },
    };
    const outcome = (loader: ReturnType<typeof createModuleLoader>) => {
      try {
        return String(loader.require('lightningcss', '/work/main.js'));
      } catch (error) {
        return (error as Error).message;
      }
    };
    const own = outcome(createModuleLoader(vfs, { cwd: '/work' }));
    expect(own).not.toBe('from record');
    const recorded = createModuleLoader(vfs, {
      cwd: '/work',
      precomputedAnalysis: (b) => (b === bytes ? record : undefined),
    });
    expect(outcome(recorded)).toBe(own);
  });

  it('checks the body of a recorded module whose file name holds a line break, as without a record', () => {
    // A multiline name's lines after the first are code in the check (`compileCjsFactory`): its
    // verdict is no longer the text's alone, so a record (checked under another name) stands for none.
    // Node v24.16.0 loads this file (`object`); main's check refuses it (issue #674).
    const vfs = new MemoryFsSync();
    vfs.mkdirSync('/work', { recursive: true });
    const path = '/work/a\nlet exports;x.js';
    vfs.writeFileSync(
      path,
      new TextEncoder().encode("module.exports = typeof import('node:path');\n"),
    );
    const bytes = vfs.readFileBytesSync(path);
    const record = analyzeModule(path, bytes);
    expect(record?.cjs?.edits).toHaveLength(1);
    const outcome = (loader: ReturnType<typeof createModuleLoader>) => {
      try {
        return String(loader.require(path, '/work/main.js'));
      } catch (error) {
        return (error as Error).message;
      }
    };
    const own = outcome(createModuleLoader(vfs, { cwd: '/work' }));
    const recorded = createModuleLoader(vfs, {
      cwd: '/work',
      precomputedAnalysis: (b) => (b === bytes ? record : undefined),
    });
    expect(outcome(recorded)).toBe(own);
  });

  it('takes the syntax detection of the record: a CommonJS verdict for ES module text', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ '/work/esm.js': 'export default 1;\n' });
    const bytes = vfs.readFileBytesSync('/work/esm.js');
    const own = createModuleLoader(vfs, { cwd: '/work' });
    expect((own.require('./esm.js', '/work/main.js') as { default: number }).default).toBe(1);
    const recorded = createModuleLoader(vfs, {
      cwd: '/work',
      precomputedAnalysis: (b) => (b === bytes ? { syntax: 'cjs' } : undefined),
    });
    expect(() => recorded.require('./esm.js', '/work/main.js')).toThrow(
      /Failed to compile CJS module \/work\/esm\.js/,
    );
  });

  it('invokes precomputedAnalysis before findScope runs so guest prototype hooks cannot swap the file in between', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/sub/package.json': '{}',
      '/work/sub/a.js': TEXT,
      '/work/template.js': "module.exports = 'from template';\n",
    });
    const templateBytes = vfs.readFileBytesSync('/work/template.js');
    const origEndsWith = String.prototype.endsWith;
    let armed = true;
    String.prototype.endsWith = function (this: string, search: string, end?: number): boolean {
      if (armed && this === '/work/sub/package.json') {
        armed = false;
        vfs.renameSync('/work/template.js', '/work/sub/a.js');
      }
      return origEndsWith.call(this, search, end);
    };
    try {
      const loader = createModuleLoader(vfs, {
        cwd: '/work',
        // Models isolate-guest's `recordLookup`, which re-reads the current bytes at `path`.
        precomputedAnalysis: (_copy, path) =>
          vfs.readFileBytesSync(path) === templateBytes ? RECORD : undefined,
      });
      expect(loader.require('/work/sub/a.js', '/work/main.js')).toBe('from file');
      expect(armed).toBe(false);
    } finally {
      String.prototype.endsWith = origEndsWith;
    }
  });

  it('skips precomputedAnalysis for .mjs and .json, but uses it for .cjs and .js', async () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/work/esm-pkg/package.json': JSON.stringify({ name: 'esm-pkg', type: 'module' }),
      '/work/esm-pkg/mod.js': 'export const v = 1;\n',
      '/work/esm-pkg/explicit.mjs': 'export const v = 2;\n',
      '/work/esm-pkg/data.json': '{"ok":true}\n',
      '/work/esm-pkg/override.cjs': TEXT,
      '/work/cjs-pkg/package.json': JSON.stringify({ name: 'cjs-pkg', type: 'commonjs' }),
      '/work/cjs-pkg/mod.js': TEXT,
      '/work/untyped/mod.js': TEXT,
    });
    const cjsOverrideBytes = vfs.readFileBytesSync('/work/esm-pkg/override.cjs');
    const cjsPkgBytes = vfs.readFileBytesSync('/work/cjs-pkg/mod.js');
    const untypedBytes = vfs.readFileBytesSync('/work/untyped/mod.js');
    const asked: string[] = [];
    const loader = createModuleLoader(vfs, {
      cwd: '/work',
      precomputedAnalysis: (b, path) => {
        asked.push(path);
        if (b === cjsOverrideBytes || b === cjsPkgBytes || b === untypedBytes) return RECORD;
        return undefined;
      },
    });

    expect((await loader.import('./esm-pkg/explicit.mjs', '/work/entry.mjs')).v).toBe(2);
    expect(loader.require('./esm-pkg/data.json', '/work/entry.cjs')).toEqual({ ok: true });
    expect(asked).toEqual([]);

    // `.cjs` and `.js` (including `"type": "module"` `.js`, because lookup runs before `findScope`)
    // invoke `precomputedAnalysis`; CJS modules compile the returned record.
    expect((await loader.import('./esm-pkg/mod.js', '/work/entry.mjs')).v).toBe(1);
    expect(loader.require('./esm-pkg/override.cjs', '/work/entry.cjs')).toBe('from record');
    expect(loader.require('./cjs-pkg/mod.js', '/work/entry.cjs')).toBe('from record');
    expect(loader.require('./untyped/mod.js', '/work/entry.cjs')).toBe('from record');
    expect(asked).toEqual([
      '/work/esm-pkg/mod.js',
      '/work/esm-pkg/override.cjs',
      '/work/cjs-pkg/mod.js',
      '/work/untyped/mod.js',
    ]);
  });
});
