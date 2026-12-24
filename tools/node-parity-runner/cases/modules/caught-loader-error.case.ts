import type { ParityCase } from '../../src/types.ts';

/** A caught loader error is Node's plain `Error`: its keys, name, class and stack head (the words of `ERR_REQUIRE_*` are rifty's: not printed). */
const c: ParityCase = {
  setup: {
    files: {
      'tla.mjs': 'await null; export const a = 1;',
      'cycle.mjs': "import './back.cjs'; export const a = 1;",
      'back.cjs': "require('./cycle.mjs');",
      'node_modules/pkg/package.json': '{ "name": "pkg", "exports": { "./a": "./a.js" } }',
      'node_modules/pkg/a.js': '',
    },
  },
  code: `
    const show = (label, e) => {
      console.log(label, e.code, Object.keys(e).join(), Object.hasOwn(e, 'name'), e.name);
      console.log(e.constructor === Error, e.constructor.name, e instanceof Error, Object.keys({ ...e }).join());
      console.log(e.stack.split(':')[0], '|', String(e).split(':')[0], '|', Object.getOwnPropertyDescriptor(e, 'stack') !== undefined);
      console.log(JSON.stringify(Object.keys(JSON.parse(JSON.stringify(e)))));
    };
    for (const id of ['./nope', 'nope', 'nope/deep.js', './tla.mjs', './cycle.mjs']) {
      try { require(id); console.log(id, 'loaded'); } catch (e) { show(id, e); }
    }
    for (const id of ['pkg', 'pkg/b.js', 'pkg/package.json']) {
      for (const load of [require, require.resolve])
        try { load(id); console.log(id, 'loaded'); } catch (e) {
          show(id, e);
          console.log(e.message.replaceAll(__dirname, '.'));
        }
    }
  `,
};

export default c;
