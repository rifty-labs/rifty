import type { ParityCase } from '../../src/types.ts';

/** A program that writes `Module.wrapper` or `Module.wrap`: every later CommonJS file is compiled with it. */
export default {
  kind: 'cjs',
  setup: {
    files: {
      'one.js':
        'const own = 1; module.exports = { own, added: typeof added, args: arguments.length };',
      'comment.js': 'module.exports = 5 //',
      'broken.js': 'module.exports = (;',
      'returns.js': 'module.exports = 7; return;',
      'strict.js': '"use strict"; module.exports = (function () { return this; })() === undefined;',
      'typeless.js': 'export default 1;',
      'typed.mjs': 'export default 1;',
      'untyped.ts': 'export const n: number = 6;',
      'typed.cts': 'const n: number = 4; module.exports = [n, typeof added];',
      'data.json': '{ "a": 1 }',
      'dynamic.js': "module.exports = import('./typed.mjs').then((m) => m.default);",
      'requires.js': "module.exports = [typeof added, require('./inner.js')];",
      'inner.js': 'module.exports = typeof added;',
    },
  },
  code: `const Module = require('node:module');
const { wrap, wrapper } = Module, halves = [wrapper[0], wrapper[1]];
const files = ['one', 'comment', 'broken', 'returns', 'strict', 'typeless', 'typed.mjs', 'typed.cts', 'data.json', 'requires'];
const load = (name) => {
  const file = require.resolve('./' + name);
  delete require.cache[file];
  delete require.cache[require.resolve('./inner.js')];
  try { return JSON.stringify(require(file)); } catch (e) { return [/^NotImpl/.test(e.name) ? e.message : 'throws', file in require.cache].join(' '); }
};
const under = (name, set, list = files) => {
  set();
  for (const file of list) console.log(name, file, load(file));
  Module.wrap = wrap; Module.wrapper = wrapper; wrapper[0] = halves[0]; wrapper[1] = halves[1];
};
console.log(JSON.stringify([wrap('x'), wrapper, Object.keys(wrapper), Array.isArray(wrapper)]));
// Reading and calling are no writes: ES module text is still found by its syntax, until "restored".
for (const file of ['typeless', 'untyped.ts']) console.log('before', load(file));
under('head', () => { wrapper[0] += 'var added = 1;'; });
under('tail', () => { wrapper[1] = '\\n;module.exports.tail = own;' + wrapper[1]; }, ['one']);
under('comment', () => { wrapper[1] = ' //' + wrapper[1]; }, ['one', 'comment']);
under('wrapped', () => { Module.wrap = (script) => wrap('var added = 2;' + script); }, ['one', 'typed.cts', 'requires']);
under('replaced', () => { Module.wrapper = [wrapper[0] + 'var added;', wrapper[1]]; }, ['one', 'broken']);
under('defined', () => { Object.defineProperty(wrapper, 0, { value: halves[0] + 'var added = "";' }); }, ['one']);
under('restored', () => {}, ['one', 'typeless', 'untyped.ts']);
console.log(Module.wrap === wrap, Module.wrapper === wrapper, wrapper.length);
wrapper[0] += 'var added = 1;';
import('./one.js').then((m) => console.log('import', m.default.added)).then(() => require('./dynamic.js')).then((v) => {
  console.log('dynamic', v);
  delete require.cache[require.resolve('./one.js')];
  new Module('m')._compile('console.log("compiled", typeof added)', __dirname + '/m.js');
  require('node:vm').runInThisContext(Module.wrap('console.log("vm", typeof added)'))();
});`,
} satisfies ParityCase;
