import type { ParityCase } from '../../src/types.ts';

/** The names `import` finds in a CommonJS file, read from its text before it runs (ADR-0687). */
const c: ParityCase = {
  kind: 'esm',
  code: `
    import { ok } from './exif.cjs';
    import { Foo } from './literal.cjs';
    console.log(ok, Object.keys(Foo).includes('y'));
    for (const file of ['exif', 'start', 'literal', 'child', 'twice', 'skipped', 'esm', 'getter'])
      console.log(file, Object.keys(await import('./' + file + '.cjs')).sort().join());
    await import('./named-esm.mjs').catch((error) => console.log(error.name));
  `,
  setup: {
    files: {
      'exif.cjs': 'function getExif() { return 84; }\nexports.ok = getExif() / 2;',
      'start.cjs': 'typeof /"/.test("x"); exports.ok = 42;',
      'literal.cjs': 'module.exports = { Foo: require("./target.mjs"), other: 2 };',
      'child.cjs': 'module.exports = { exif: require("./exif.cjs"), other: 2 };',
      'a.cjs': 'exports.first = 1;',
      'b.cjs': 'exports.second = 2;',
      'twice.cjs':
        'var m = require("./a.cjs");\nvar m = require("./b.cjs");\nObject.keys(m).forEach(function (k) { if (k !== "default") exports[k] = m[k]; });',
      'skipped.cjs':
        'try { module.exports = require("not-installed"); } catch { exports.fallback = 1; }',
      'esm.cjs': 'module.exports = require("./target.mjs");',
      'target.mjs': 'export const y = 1;',
      'named-esm.mjs': 'import { y } from "./esm.cjs"; console.log(y);',
      'getter.cjs':
        'Object.defineProperty(exports, "a", { configurable: true, get() { return 1 + 1; } });\nObject.defineProperty(exports, "b", { get() { return 1 + 1; } });\nexports.c = 3; Object.defineProperty(exports, "a", { value: 1 });',
    },
  },
};

export default c;
