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
    for (const file of ['suffix', 'late', 'body'])
      console.log(file, Object.keys(await import('./' + file + '.cjs')).sort().join());
    for (const file of ['named-esm.mjs', 'named-cycle.mjs', 'star-cycle.mjs', 'bare-cycle.mjs', 'null.cjs'])
      await import('./' + file).catch((error) => console.log(error.name));
    const { cache, extensions, resolve } = createRequire(import.meta.url);
    await import('./again-a.cjs?1');
    for (const file of ['a', 'b', 'c']) delete cache[resolve('./again-' + file + '.cjs')];
    await import('./again.mjs').catch((error) => console.log(error.name));
    const require = createRequire(import.meta.url);
    require('./before.cjs');
    registerHooks({ resolve: (specifier, context, nextResolve) => nextResolve(specifier, context) });
    require('./resolved.cjs');
    require('./getter-hit.cjs');
    const hit = cache[resolve('./getter-hit.cjs')];
    Object.defineProperty(cache, hit.filename, { get: () => hit, configurable: true });
    console.log((await import('./getter-hit.cjs')).old);
    delete cache[hit.filename];
    let edits = 0;
    let changed = 'none';
    registerHooks({
      load(url, context, nextLoad) {
        if (url.replace('?2', '').endsWith(changed))
          return { format: 'commonjs', source: 'exports.fresh = 2;', shortCircuit: true };
        if (url.endsWith('/refused.cjs')) throw new Error('hook');
        if (/(once|shared|ran)\\.cjs$/.test(url)) console.log(url.split('/').pop(), context.conditions.includes('import'));
        if (url.endsWith('/edited.cjs')) {
          edits += 1;
          return { format: 'commonjs', source: 'exports.edit' + edits + ' = 1;', shortCircuit: true };
        }
        if (url.endsWith('/texts.cjs') && context.conditions.includes('import'))
          return { format: 'commonjs', source: 'exports.imported = 1;', shortCircuit: true };
        return nextLoad(url, context);
      },
    });
    for (const file of ['once', 'shared', 'texts']) await import('./' + file + '.mjs');
    await import('./evicted-by.cjs');
    delete cache[resolve('./evicted.cjs')];
    changed = '/evicted.cjs';
    console.log(require('./evicted.cjs').fresh);
    await import('./evicted.mjs').catch((error) => console.log(error.name));
    changed = '/resolved.cjs';
    await import('./resolved.mjs').catch((error) => console.log(error.name));
    changed = '/getter-hit.cjs';
    console.log((await import('./getter-hit.cjs?2')).fresh);
    await import('./before-by.cjs');
    delete cache[resolve('./before.cjs')];
    changed = '/before.cjs';
    console.log(require('./before.cjs').fresh);
    console.log((await import('./before-again.cjs')).fresh);
    require('./ran.cjs');
    changed = '/ran.cjs';
    console.log((await import('./ran-by.cjs')).old);
    for (const turn of [1, 2, 3]) {
      console.log(Object.keys(await import('./edited' + turn + '.cjs')).sort().join());
      delete cache[resolve('./edited.cjs')];
    }
    extensions['.cjs'] = extensions['.js'];
    console.log(Object.keys(await import('./handled.cjs')).join());
    delete extensions['.cjs'];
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
      ...cycle('again'),
      'again.mjs':
        'import "./again-a.cjs?1"; import { c } from "./again-a.cjs?2"; import "./again-b.cjs"; console.log(c);',
      'evicted.cjs': 'exports.old = 1;',
      'evicted-by.cjs': 'module.exports = require("./evicted.cjs");',
      'evicted.mjs': 'import { fresh } from "./evicted.cjs"; console.log(fresh);',
      'before.cjs': 'exports.old = 1;',
      'before-by.cjs': 'module.exports = require("./before.cjs");',
      'before-again.cjs': 'module.exports = require("./before.cjs");',
      'resolved.cjs': 'module.exports = { fresh: 1 };',
      'resolved-by.cjs': 'module.exports = require("./resolved.cjs");',
      'resolved.mjs': 'import { fresh } from "./resolved-by.cjs"; console.log(fresh);',
      'getter-hit.cjs': 'exports.old = 1;',
      'ran.cjs': 'exports.old = 1;',
      'ran-by.cjs': 'module.exports = require("./ran.cjs");',
      'leaf.foo': 'exports.before = 1;',
      'suffix.cjs': 'module.exports = require("./leaf.foo");',
      'late.cjs':
        'require.extensions[".bar"] = require.extensions[".js"]; module.exports = require("./leaf.bar");',
      'leaf.bar': 'exports.late = 1;',
      ...cycle('body'),
      'body.mjs': 'import "./body-c.cjs";',
      'body.cjs':
        'exports.own = 1; require("./body.mjs"); module.exports = { ...require("./body-a.cjs") };',
      'texts.cjs': 'exports.required = 42;',
      'texts-a.cjs': 'module.exports = require("./texts.cjs");',
      'texts-b.cjs': 'module.exports = require("./texts.cjs");',
      'texts.mjs':
        'import "./texts-a.cjs"; import "./texts.cjs"; import { required } from "./texts-b.cjs"; console.log(required);',
      'edited.cjs': '',
      'edited1.cjs': 'module.exports = require("./edited.cjs");',
      'edited2.cjs': 'module.exports = require("./edited.cjs");',
      'edited3.cjs': 'module.exports = require("./edited.cjs");',
      'handled.cjs': 'module.exports = require("./handled-leaf.cjs");',
      'handled-leaf.cjs': 'exports.run = 1;',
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
