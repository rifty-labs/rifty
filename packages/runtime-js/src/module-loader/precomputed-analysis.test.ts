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
    helpers: cjsHelperNames(TEXT, false),
    functions: [{ start: at, end: at + 'from file'.length, text: 'from record' }],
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
    for (const record of records.values()) expect(record?.cjs?.imports).toHaveLength(1);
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
});
