import type { ParityCase } from '../../src/types.ts';

/** Names a replaced `_resolveFilename` answers that are no absolute path, and other tables a program writes. */
export default {
  setup: {
    files: {
      'lib/dep.js': "module.exports = 'dep';",
      'lib/outer.js': "module.exports = { dep: require('./dep'), dir: __dirname };",
      'lib/data.json': '{"v":"data"}',
      'lib/x.mjs': "export const v = 'esm';",
      'node_modules/c/package.json':
        '{"exports":{"custom":"./custom.js","default":"./default.js"}}',
      'node_modules/c/custom.js': "module.exports = 'custom';",
      'node_modules/c/default.js': "module.exports = 'default';",
      'node_modules/d/package.json':
        '{"exports":{"require":"./require.js","default":"./default.js"}}',
      'node_modules/d/require.js': "module.exports = 'require';",
      'node_modules/d/default.js': "module.exports = 'default';",
      'node_modules/e/package.json': '{"exports":{"extra":"./extra.js","default":"./default.js"}}',
      'node_modules/e/extra.js': "module.exports = 'extra';",
      'node_modules/e/default.js': "module.exports = 'default';",
      'node_modules/fs/index.js': "module.exports = 'package fs';",
      'package.json': '{"imports":{"#own":"./lib/dep.js"}}',
    },
  },
  code: `
const M = require('module');
const path = require('path');
const at = (...p) => path.join(__dirname, ...p);
const fromCwd = (file) => path.relative(process.cwd(), at(file));
const run = (fn) => { try { return fn(); } catch (e) { return [e.name, e.code, String(e.message).split('\\n')[0].split(__dirname).join('.')]; } };
const row = (label, ...values) => console.log(label, JSON.stringify(values));
const answered = (value, fn) => {
  const original = M._resolveFilename;
  M._resolveFilename = function (request) { return request === 'asked' ? value : original.apply(this, arguments); };
  try { return run(() => fn(() => module.require('asked'))); } finally { M._resolveFilename = original; delete M._cache[value]; }
};

const outer = fromCwd('lib/outer.js');
row('from the cwd', answered(outer, (load) => { const got = load(); return [got.dep, got.dir === path.dirname(outer), M._cache[outer].exports === got, module.children.at(-1).id === outer]; }));
row('json', answered(fromCwd('lib/data.json'), (load) => load()));
row('an ES module', answered(fromCwd('lib/x.mjs'), (load) => load().v));
row('no file', answered('lib/gone.js', (load) => load()), answered(42, (load) => load()), answered({}, (load) => load()));
row('node: is a name of a file', answered('node:fs', (load) => load()));
row('in the cache', answered('virtual:held', (load) => { M._cache['virtual:held'] = { exports: 'held', loaded: true }; return load(); }));
M._extensions['.virtual'] = (m, file) => { m._compile('module.exports = [__filename, __dirname, module.id];', file); };
row('of a handler', answered('virtual:x.virtual', (load) => load()));
delete M._extensions['.virtual'];

M._cache.fs = { exports: 'held fs', loaded: true };
row('a builtin in the cache', require('fs'), module.require('fs'), require('node:fs') === 'held fs');
delete M._cache.fs;
row('and out of it', typeof require('fs').readFileSync);

row('conditions', path.basename(M._resolveFilename('c', module, false, { conditions: new Set(['custom']) })), path.basename(M._resolveFilename('c', module)), path.basename(M._resolveFilename('c', module, false, { conditions: new Set(['custom']) })), require('c'));
row('_findPath of a builtin name', path.relative(__dirname, M._findPath('fs', [at('node_modules')])), M._findPath('#own', [at('node_modules')]));
const find = M._findPath;
const given = [];
M._findPath = function (request, paths, isMain, conditions) {
  given.push([...conditions].sort());
  return find.call(this, request, paths, isMain, new Set([...conditions, 'extra']));
};
row('conditions _findPath gets', run(() => require('d')), run(() => require('e')), given);
M._findPath = find;
row('_preloadModules', run(() => M._preloadModules(['#own'])));
const url = new URL('file:///x/lib/x.js');
const parent = (filename) => ({ id: 'x', filename, paths: [] });
row('a parent of an odd filename', run(() => M._resolveFilename('./lib/dep', parent(url))), run(() => M._load('./lib/dep', parent(42), false)), run(() => M._resolveFilename('node:fs', parent(url))));
const changing = (...answers) => ({ id: 'x', paths: [], get filename() { return answers.length > 1 ? answers.shift() : answers[0]; } });
row('behind a getter', path.relative(__dirname, M._resolveFilename('./dep', changing(at('x.js'), at('lib/x.js')))), run(() => M._resolveFilename('./dep', changing(at('lib/x.js'), 42))));
row('one directory, one answer', module.constructor._load('./lib/dep', { id: at('a.js'), filename: at('a.js') }), run(() => M._load('./lib/dep', { id: at('lib/b.js'), filename: at('lib/b.js') })));
row('odd answers', answered(undefined, (load) => load()), run(() => answered(url, (load) => load())[1]));
row('_compile of no module', run(() => M.prototype._compile.call({}, '1', at('q.js'))), run(() => M.prototype._compile.call(undefined, '1', at('q.js'))));
const old = new M(at('old.js'), null);
const proto = M.prototype;
M.prototype = { ...proto };
row('_compile of a module of another prototype', run(() => proto._compile.call(old, 'return 1', at('old.js'))));
M.prototype = proto;
`,
} satisfies ParityCase;
