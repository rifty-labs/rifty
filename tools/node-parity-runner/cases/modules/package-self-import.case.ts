import type { ParityCase } from '../../src/types.ts';

const json = (value: unknown) => JSON.stringify(value);
const NESTED_BLOCK = { node: { import: null, require: null }, default: './nested.cjs' };

/** A package asked for by its own name from inside it: its `exports` answer before `node_modules`, for `require` and `import`. */
export default {
  code: String.raw`const { createRequire } = require('node:module');
// An import's miss has another code here (compat modules.md); a refused subpath has Node's.
const code = ({ code }) => (code === 'ERR_PACKAGE_PATH_NOT_EXPORTED' ? code : 'a miss');
const get = (load, id) => { try { const m = load(id); return JSON.stringify(m.default ?? m); } catch (e) { return code(e); } };
const PLACES = {
  app: ['app', 'app/feature', 'app/wild/one', 'app/wild/hidden', 'app/private', 'app/lib/main.cjs', 'app/', 'app/package.json', '#self', 'dep', 'appendix'],
  'app/lib/deep': ['app', 'app/feature'],
  'app/inner': ['app', 'inner', 'inner/x'],
  scoped: ['@org/tool', '@org/tool/sub', '@org/other', '@org'],
  string: ['string', 'string/main.cjs'],
  plain: ['plain', 'plain/main.cjs'],
  nothing: ['nothing', 'nothing/main.cjs'],
  slashed: ['a/b', 'a/b/c', 'a'],
  blocked: ['blocked/open', 'blocked/shut', 'blocked/nested', 'blocked/list', 'blocked/empty', '#open', '#shut', '#nested'],
  array: ['array', 'array/x'],
  'app/node_modules/dep': ['dep', 'dep/more', 'app'],
  'app/node_modules/.cache/x': ['app', '#self'],
  'app/node_modules/bare/lib': ['app', 'dep'],
  outside: ['app'],
};
(async () => {
  for (const [dir, ids] of Object.entries(PLACES)) {
    const require = createRequire(__dirname + '/' + dir + '/any.js');
    const { load, resolve } = await import('./' + dir + '/load.mjs');
    for (const id of ids) {
      let imported;
      try { const m = await load(id); imported = JSON.stringify(m.default); } catch (e) { imported = code(e); }
      let place;
      try { place = resolve(id).replace(/^file:.*?\/(?=app|scoped|string|plain|nothing|slashed|blocked|array|outside)/, ''); } catch (e) { place = code(e); }
      console.log(dir, id, '|', get(require, id), '|', imported, '|', place);
    }
  }
  const inApp = createRequire(__dirname + '/app/any.js'), { load } = await import('./app/load.mjs');
  for (const id of ['app/gone', 'app/folder']) console.log(id, get(inApp, id), await load(id).catch(code));
  console.log(get(require, './app/lib/asks.cjs'), (await import('./app/lib/asks.mjs')).default);
})();
`,
  setup: {
    files: {
      'app/package.json': json({
        name: 'app',
        exports: {
          '.': { import: './lib/main.mjs', require: './lib/main.cjs' },
          './feature': { node: { default: './lib/feature.cjs' } },
          './wild/*': './lib/wild/*.cjs',
          './wild/hidden': null,
          './gone': './lib/gone.cjs',
          './folder': './lib',
        },
        imports: { '#self': 'app/feature' },
      }),
      'app/lib/main.cjs': "module.exports = 'main, required';",
      'app/lib/main.mjs': "export default 'main, imported';",
      'app/lib/feature.cjs': "module.exports = 'feature';",
      'app/lib/wild/one.cjs': "module.exports = 'one';",
      'app/lib/wild/hidden.cjs': "module.exports = 'hidden';",
      'app/lib/asks.cjs':
        "module.exports = [require('app'), require('app') === require('./main.cjs'), require('app/feature')];",
      'app/lib/asks.mjs':
        "import main from 'app'; import same from './main.mjs'; import feature from 'app/feature'; export { default as again } from 'app';\nexport default [main, main === same, feature].join();",
      // The package's own `exports` win over an installed copy.
      'app/node_modules/app/package.json': json({ name: 'app', main: 'x.js' }),
      'app/node_modules/app/x.js': "module.exports = 'installed copy';",
      'app/node_modules/dep/package.json': json({ name: 'dep', exports: './dep.cjs' }),
      'app/node_modules/bare/package.json': '{}',
      'app/node_modules/dep/dep.cjs': "module.exports = 'dep';",
      'app/inner/package.json': json({ name: 'inner', exports: { './x': './x.cjs' } }),
      'app/inner/x.cjs': "module.exports = 'inner x';",
      'scoped/package.json': json({
        name: '@org/tool',
        exports: { '.': './main.cjs', './sub': './sub.cjs' },
      }),
      'scoped/main.cjs': "module.exports = 'scoped';",
      'scoped/sub.cjs': "module.exports = 'scoped sub';",
      'string/package.json': json({ name: 'string', exports: './main.cjs' }),
      'string/main.cjs': "module.exports = 'string';",
      // No `exports`: a package does not see itself.
      'plain/package.json': json({ name: 'plain', main: './main.cjs' }),
      'plain/main.cjs': "module.exports = 'plain';",
      'nothing/package.json': json({ name: 'nothing', main: './main.cjs', exports: null }),
      'nothing/main.cjs': "module.exports = 'nothing';",
      'slashed/package.json': json({
        name: 'a/b',
        exports: { '.': './main.cjs', './c': './main.cjs' },
      }),
      'slashed/main.cjs': "module.exports = 'slashed';",
      // `null` blocks: neither the pattern beside it nor a later condition is tried.
      'blocked/package.json': json({
        name: 'blocked',
        exports: {
          './*': './*.cjs',
          './shut': null,
          './nested': NESTED_BLOCK,
          './list': { node: [null], default: './open.cjs' },
          './empty': { node: [], default: './open.cjs' },
        },
        imports: { '#*': './*.cjs', '#shut': null, '#nested': NESTED_BLOCK },
      }),
      // An array is the target of the package itself: a subpath key in it is no condition.
      'array/package.json': json({
        name: 'array',
        exports: [{ './x': './main.cjs' }, './main.cjs'],
      }),
      'array/main.cjs': "module.exports = 'array';",
      ...Object.fromEntries(
        ['open', 'shut', 'nested'].map((n) => [`blocked/${n}.cjs`, `module.exports = '${n}';`]),
      ),
      ...Object.fromEntries(
        [
          'app',
          'app/lib/deep',
          'app/inner',
          'scoped',
          'string',
          'plain',
          'nothing',
          'slashed',
          'blocked',
          'array',
          'app/node_modules/dep',
          'app/node_modules/.cache/x',
          'app/node_modules/bare/lib',
          'outside',
        ].map((dir) => [
          `${dir}/load.mjs`,
          'export const load = (id) => import(id); export const { resolve } = import.meta;',
        ]),
      ),
    },
  },
} satisfies ParityCase;
