import type { ParityCase } from '../../src/types.ts';

/** Every member of `Module` that loading goes through, wrapped as tracers wrap them: who is asked, in Node's order. */
export default {
  setup: {
    files: {
      'a.js': 'module.exports = 1;',
      'b.js': 'module.exports = 1;',
      'c.js': 'module.exports = 1;',
      'd.js': 'module.exports = 1;',
      'e.js': "require('./d');",
      'j.json': '{"j":1}',
      'm.mjs': 'export const m = 1;',
      'throws.js': "require('./d'); throw new Error('expected');",
      'sub/.keep': '',
      'node_modules/pk/index.js': 'module.exports = 1;',
      'node_modules/own/package.json': '{"name":"own","exports":"./main.js"}',
      'node_modules/own/main.js': "exports.self = () => require('own') === exports;",
    },
  },
  code: `
const M = require('module');
const path = require('path');
const { createRequire } = M;
let log;
const name = (x) => x === __dirname ? '.' : typeof x === 'string' ? path.basename(x) : x === undefined ? '-' : x === null ? 'null' : typeof x;
const wrap = (on, key, args) => {
  const original = on[key];
  on[key] = function (...a) { log?.push(key + '(' + args(a).map(name) + ')/' + a.length); return original.apply(this, a); };
};
wrap(M, '_load', (a) => [a[0], a[1] && 'parent', String(a[2])]);
for (const key of ['_resolveFilename', '_nodeModulePaths', '_resolveLookupPaths', '_findPath']) wrap(M, key, (a) => [a[0]]);
for (const key of ['require', 'load']) wrap(M.prototype, key, (a) => [a[0]]);
wrap(M.prototype, '_compile', (a) => [a[1]]);
for (const key of ['.js', '.json']) wrap(M._extensions, key, (a) => [a[1]]);
const step = (label, run) => {
  log = [];
  try { run(); } catch (e) { log.push('! ' + (e.code ?? e.message)); }
  console.log(label, '|', log.join(' '));
  log = undefined;
};
step('first', () => require('./a'));
step('again', () => require('./a'));
step('another directory', () => createRequire(__dirname + '/sub/x.js')('../a'));
step('package', () => require('pk'));
step('package again', () => require('pk'));
step('own name', () => require('own').self());
step('builtin', () => require('fs'));
step('node:', () => require('node:fs'));
step('json', () => require('./j.json'));
step('resolve', () => require.resolve('./b'));
step('resolve paths', () => require.resolve('pk', { paths: [__dirname] }));
step('resolve builtin', () => require.resolve('fs'));
step('lookup paths', () => require.resolve.paths('pk'));
step('module.require', () => module.require('./b'));
step('createRequire', () => createRequire(__filename)('./c'));
step('es module', () => require('./m.mjs'));
step('nested', () => require('./e'));
step('missing', () => require('./zz'));
step('throws', () => require('./throws'));
step('throws again', () => require('./throws'));
step('_load', () => M._load(__dirname + '/a.js', null, false));
step('new Module().load()', () => new M(__dirname + '/a.js', module).load(__dirname + '/a.js'));
`,
} satisfies ParityCase;
