import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initSync, parse as parseWithWasm } from 'cjs-module-lexer';
import { describe, expect, it } from 'vitest';
import { parse } from './cjs-lexer/generated/cjs-lexer.js';

// Node reads a CommonJS file's names with the package's wasm (its `import` entry): the oracle here.
initSync();

type Lexer = (source: string) => { exports: string[]; reexports: string[] };

/** What the loader takes: a text the lexer refuses names nothing (Node's `cjsPreparseModuleExports`). */
function answer(lex: Lexer, source: string): { names: string[]; reexports: string[] } {
  try {
    const { exports, reexports } = lex(source);
    return { names: [...exports], reexports: [...reexports] };
  } catch {
    return { names: [], reexports: [] };
  }
}

const MB = 1024 * 1024;
const FILLER = 'function f(a) { return a ? /[/]/.test(`${a}`) : a / 2; } // filler\n';

const CASES: Record<string, string> = {
  empty: '',
  hashbang: '#!/usr/bin/env node\nexports.a = 1;',
  'byte order mark': '\uFEFFexports.a = 1;',
  'module.exports of a literal': 'module.exports = { a, b: 1, "c d": 2, ...require("./x") };',
  'reexport of a require': 'module.exports = require("./x");',
  'reexport of an empty name': 'module.exports = require("");',
  'star reexports by TypeScript':
    '__exportStar(require("./a"), exports); __export(require("./b"));',
  'getter by defineProperty':
    'Object.defineProperty(exports, "a", { enumerable: true, get: function () { return b.c; } });',
  'unsafe getter': 'Object.defineProperty(exports, "a", { get() { return sideEffect(); } });',
  'esbuild hint': '0 && (module.exports = { a, b, ...require("./c") });',
  'names with escapes and pairs':
    'exports["\\u{1F310}"] = 1; exports["\\u007f\\n"] = 2; exports["\\uD83C"] = 3; exports["🌐"] = 4;',
  'identifiers with escapes':
    'exports.\\u0061b = 1; exports.a\\u0062 = 2; module.exports = { \\u0063d, e\\u0066, g };',
  'closing brace too many': 'exports.a = 1; } exports.b = 2;',
  'closing parenthesis too many': 'exports.a = 1; ) exports.b = 2;',
  'open brace at the end': 'exports.a = 1; function f() {',
  'open template at the end': 'exports.a = 1; `text ${ b',
  'open string at the end': 'exports.a = 1; "text',
  'open comment at the end': 'exports.a = 1; /* text',
  'open regular expression at the end': 'exports.a = 1; x = /text',
  'import declaration': 'exports.a = 1; import b from "b";',
  'export declaration': 'exports.a = 1; export const b = 1;',
  'import.meta': 'exports.a = 1; import.meta.url;',
  'dynamic import': 'exports.a = 1; import("b").then(() => { exports.c = 1; });',
  'nesting to 1000': `${'{'.repeat(1000)}exports.a = 1;${'}'.repeat(1000)}exports.b = 2;`,
  '24 MB of code': `exports.a = 1;\n${FILLER.repeat((24 * MB) / FILLER.length)}exports.b = 2;`,
  'one 24 MB string': `exports.a = "${'x'.repeat(24 * MB)}"; exports.b = 2;`,
  'one 24 MB comment': `exports.a = 1; /*${'\n'.repeat(24 * MB)}*/ exports.b = 2;`,
};

describe('the CommonJS lexer against the wasm Node runs', () => {
  it.each(Object.entries(CASES))('%s', (_name, source) => {
    expect(answer(parse, source)).toEqual(answer(parseWithWasm, source));
  });

  it('names what Node names after a text that ends early', () => {
    expect(parse('exports.a = 1; } exports.b = 2;')).toEqual({ exports: ['a'], reexports: [] });
    expect(parse('exports.a = 1; function f() {')).toEqual({ exports: ['a'], reexports: [] });
    expect(() => parse('exports.a = 1; export {};')).toThrow();
  });

  it('gives one answer on the compilers and the packages the repository installs', () => {
    const roots = ['typescript', 'esbuild', 'vitest', '@playwright/test'].map((name) =>
      fileURLToPath(new URL(`../../../../node_modules/${name}/`, import.meta.url)),
    );
    let files = 0;
    let named = 0;
    const differ: string[] = [];
    for (const root of roots)
      for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !/\.[cm]?js$/u.test(entry.name)) continue;
        const path = join(entry.parentPath, entry.name);
        const source = readFileSync(path, 'utf8');
        const mine = answer(parse, source);
        files++;
        if (mine.names.length + mine.reexports.length > 0) named++;
        if (JSON.stringify(mine) !== JSON.stringify(answer(parseWithWasm, source)))
          differ.push(path);
      }
    expect(differ).toEqual([]);
    expect(files).toBeGreaterThan(40);
    expect(named).toBeGreaterThan(5);
  });
});
