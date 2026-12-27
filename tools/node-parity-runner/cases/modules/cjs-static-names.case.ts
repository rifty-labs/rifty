import type { ParityCase } from '../../src/types.ts';

/** Three files that re-export each other: which names each gives depends on the one read first. */
const cycle = (name: string): Record<string, string> => ({
  [`${name}-a.cjs`]: `exports.a = 1; module.exports = { ...require("./${name}-b.cjs") };`,
  [`${name}-b.cjs`]: `exports.b = 1; module.exports = { ...require("./${name}-c.cjs") };`,
  [`${name}-c.cjs`]: `exports.c = 1; module.exports = { ...require("./${name}-a.cjs") };`,
});

/** The names `import` finds in a CommonJS file, read from its text before it runs (ADR-0687). */
const c: ParityCase = {
  kind: 'esm',
  code: `
    import { createRequire, registerHooks } from 'node:module';
    import { ok } from './exif.cjs';
    import { Foo } from './literal.cjs';
    console.log(ok, Object.keys(Foo).includes('y'));
    for (const file of ['exif', 'start', 'literal', 'child', 'twice', 'skipped', 'esm', 'getter'])
      console.log(file, Object.keys(await import('./' + file + '.cjs')).sort().join());
    for (const file of ['c', 'inherited', 'cycle-a', 'cycle-b', 'cycle-c', 'plain', 'text'])
      console.log(file, Object.keys(await import('./' + file + '.cjs')).sort().join());
    console.log(typeof (await import('./inherited.cjs')).toString);
    createRequire(import.meta.url).extensions['.foo'] = (module) => { module.exports = { after: 2 }; };
    console.log(Object.keys(await import('./suffix.cjs')).join());
    for (const file of ['named-esm.mjs', 'named-cycle.mjs', 'star-cycle.mjs', 'bare-cycle.mjs', 'null.cjs'])
      await import('./' + file).catch((error) => console.log(error.name));
    registerHooks({
      load(url, context, nextLoad) {
        if (url.endsWith('/refused.cjs')) throw new Error('hook');
        if (/(once|shared)\\.cjs$/.test(url)) console.log(url.split('/').pop(), context.conditions.includes('import'));
        return nextLoad(url, context);
      },
    });
    for (const file of ['once', 'shared']) await import('./' + file + '.mjs');
    for (let turn = 0; turn < 2; turn++)
      await import('./hooked.cjs').then(
        (names) => console.log(Object.keys(names).sort().join()),
        (error) => console.log(error.message),
      );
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
      'c.cjs': 'exports.toString = 1; exports.real = 2;',
      'inherited.cjs': 'module.exports = { lib: require("./c.cjs") };',
      ...cycle('cycle'),
      'named-cycle.mjs': 'import { b } from "./cycle-c.cjs"; console.log(b);',
      ...cycle('star'),
      'star-cycle.mjs':
        'import { c } from "./star-a.cjs"; export * from "./star-b.cjs"; console.log(c);',
      ...cycle('bare'),
      'bare-cycle.mjs': 'import "./bare-a.cjs"; import { b } from "./bare-c.cjs"; console.log(b);',
      'leaf.foo': 'exports.before = 1;',
      'suffix.cjs': 'module.exports = require("./leaf.foo");',
      'once.cjs': 'exports.z = 42;',
      'once-a.cjs': 'module.exports = require("./once.cjs");',
      'once-b.cjs': 'module.exports = require("./once.cjs");',
      'once.mjs':
        'import "./once.cjs"; import { z } from "./once-a.cjs"; import { z as y } from "./once-b.cjs"; console.log(z, y);',
      'shared.cjs': 'exports.z = 43;',
      'shared-a.cjs': 'module.exports = require("./shared.cjs");',
      'shared-b.cjs': 'module.exports = require("./shared.cjs");',
      'shared.mjs':
        'import { z } from "./shared-a.cjs"; import { z as y } from "./shared-b.cjs"; console.log(z, y);',
      'plain.mjs': 'exports.y = 1;',
      'plain.cjs': 'try { module.exports = require("./plain.mjs"); } catch {}',
      'text.txt': 'exports.y = 1;',
      'text.cjs': 'module.exports = require("./text.txt");',
      'null.cjs': 'exports.a = 1; module.exports = null;',
      'refused.cjs': 'exports.z = 1;',
      'hooked.cjs': 'exports.own = 1; try { module.exports = require("./refused.cjs"); } catch {}',
      'getter.cjs':
        'Object.defineProperty(exports, "a", { configurable: true, get() { return 1 + 1; } });\nObject.defineProperty(exports, "b", { get() { return 1 + 1; } });\nexports.c = 3; Object.defineProperty(exports, "a", { value: 1 });',
    },
  },
};

export default c;
