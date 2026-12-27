import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lexCjsStaticExports } from './cjs-static-exports.ts';

type Answer = { names: string[]; reexports: string[] };

/** What the running Node's own lexer answers, one per source; it is never the package's wasm. */
function askNode(sources: readonly string[]): Answer[] {
  const { status, signal, stdout, stderr } = spawnSync(
    process.execPath,
    [
      '--expose-internals',
      '--no-warnings',
      '-e',
      `const { parse } = require('internal/test/binding').internalBinding('cjs_lexer');
      const answers = JSON.parse(require('fs').readFileSync(0, 'utf8')).map((source) => {
        const [names, reexports] = parse(source);
        return { names: [...names], reexports: [...new Set(reexports)] };
      });
      process.stdout.write(JSON.stringify(answers));`,
    ],
    { input: JSON.stringify(sources), encoding: 'utf8', maxBuffer: 1 << 28 },
  );
  if (status !== 0) throw new Error(`node's lexer: ${signal ?? status}\n${stderr}`);
  return JSON.parse(stdout);
}

/** The sources the two lexers answer differently. */
function differences(sources: readonly string[]): unknown[] {
  return askNode(sources).flatMap((node, index) => {
    const source = sources[index] as string;
    const { names, reexports } = lexCjsStaticExports(source);
    return JSON.stringify({ names, reexports }) === JSON.stringify(node)
      ? []
      : [{ source: source.slice(0, 200), node, rifty: { names, reexports } }];
  });
}

const MB = 1024 * 1024;
const FILLER = 'function f(a) { return a ? /[/]/.test(`${a}`) : a / 2; } // filler\n';
const star = (bindings: string, id = 'm') =>
  `${bindings}\nObject.keys(${id}).forEach(function (k) { if (k !== "default") exports[k] = ${id}[k]; });`;

const CASES: Record<string, string> = {
  empty: '',
  hashbang: '#!/usr/bin/env node\nexports.a = 1;',
  'byte order mark': '\uFEFFexports.a = 1; exports.b = 2;',
  'module.exports of a literal': 'module.exports = { a, b: 1, "c d": 2, ...require("./x") };',
  'a literal of requires': 'module.exports = { a: require("./a"), b: require("./b"), c };',
  'a literal of a quoted key and a require': 'module.exports = { "a": require("./a"), b: 1 };',
  'a word that ends as var': star('_var m = require("./a");'),
  'a regular expression after a leading block': '{}/{/.test(a); exports.b = 1;',
  'a regular expression after a hashbang': '#!/x\n/{/.test(a); exports.b = 1;',
  'a literal with a getter': 'module.exports = { a, get b() { return 1; }, c };',
  'a literal with a key get': 'module.exports = { get: a, set, get };',
  'reexport of a require': 'module.exports = require("./x");',
  'reexport of an empty name': 'module.exports = require("");',
  'star reexports by TypeScript':
    '__exportStar(require("./a"), exports); __export(require("./b"));',
  'star reexport by Babel': star('var m = require("./a");'),
  'star reexport of a name bound twice': star('var m = require("./a");\nvar m = require("./b");'),
  'star reexport of a quoted name': star(`var m = require("'x'");`),
  'star reexport of the 255th binding': star(
    Array.from({ length: 255 }, (_, i) => `var m${i} = require("./${i}");`).join('\n'),
    'm254',
  ),
  'star reexport of the 256th binding': star(
    Array.from({ length: 256 }, (_, i) => `var m${i} = require("./${i}");`).join('\n'),
    'm255',
  ),
  'getter by defineProperty':
    'Object.defineProperty(exports, "a", { enumerable: true, get: function () { return b.c; } });',
  'getter it cannot follow': 'Object.defineProperty(exports, "a", { get() { return effect(); } });',
  'getter it cannot follow, then an assignment':
    'Object.defineProperty(exports, "a", { get() { return effect(); } }); exports.a = 1;',
  'esbuild hint': '0 && (module.exports = { a, b, ...require("./c") });',
  'names with escapes and pairs':
    'exports["\\u{1F310}"] = 1; exports["\\u007f\\n"] = 2; exports["\\uD83C"] = 3; exports["🌐"] = 4; exports["\\uD83C\\uDF11"] = 5; exports["\\uD83C\\u{DF12}"] = 6;',
  'names with bytes':
    'exports["caf\\xe9"] = 1; exports["caf\\xc3\\xa9"] = 2; exports["\\x41"] = 3;',
  'names past ASCII': 'exports.é = 1; exports.名 = 2; exports.\u08be = 3; exports.a\u00a0= 4;',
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
};

describe("the CommonJS lexer against Node's own", () => {
  it.each(Object.entries(CASES))('%s', (_name, source) => {
    expect(differences([source])).toEqual([]);
  });

  it('tells a division from a regular expression after every keyword and every word that ends as one', () => {
    const keywords =
      'if for while with return typeof void delete do else case in instanceof new throw yield await debugger catch finally'.split(
        ' ',
      );
    const sources: string[] = [];
    for (const start of ['', ';', '{}', '{}\n', '#!/usr/bin/env node\n'])
      for (const before of ['', 'x', 'get', '_', '$', 'a.', 'é'])
        for (const keyword of keywords)
          for (const after of [
            ' / 2',
            '(a) / 2',
            '(a) {} / 2',
            ' {} / 2',
            '/{/',
            '(a) /{/.b',
            '{} /{/',
            " /'/",
          ])
            sources.push(`${start}${before}${keyword}${after};\nexports.last = 1;`);
    expect(differences(sources)).toEqual([]);
    expect(lexCjsStaticExports('exports.ok = getExif() / 2;').names).toEqual(['ok']);
    expect(lexCjsStaticExports('typeof /"/.a; exports.ok = 1;').names).toEqual(['ok']);
  });

  it('gives one answer on whole packages: typescript, jsdom, semver', () => {
    const roots = ['typescript', 'jsdom', 'semver'].map((name) =>
      fileURLToPath(new URL(`../../node_modules/${name}/`, import.meta.url)),
    );
    const sources = roots.flatMap((root) =>
      readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.[cm]?js$/u.test(entry.name))
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8')),
    );
    expect(differences(sources)).toEqual([]);
    const named = sources.filter((source) => lexCjsStaticExports(source).names.length > 0);
    expect(named.length).toBeGreaterThan(100);
  });
});
