import type { ParityCase } from '../../src/types.ts';

/**
 * A replaced member of `Module` decides what a file's `require` gives, and one put back no more:
 * proxyquire, mockery, module-alias, app-module-path, require-in-the-middle do no more than this.
 */
export default {
  setup: {
    files: {
      'lib/dep.js': "module.exports = 'dep';",
      'lib/dep2.js': "module.exports = 'dep2';",
      'lib/late.js': "module.exports = 'late';",
      'lib/uses.js': "module.exports = 'uses ' + require('./dep');",
      'lib/patches.js': `
const M = require('module');
const { _load } = M;
const before = require('./dep2');
M._load = function (request) { return request === './dep2' ? 'patched inside' : _load.apply(this, arguments); };
module.exports = [before, require('./dep2'), () => { M._load = _load; }];`,
      'lib/half.js': "exports.half = 1; require('refused'); exports.whole = 1;",
      'lib/x.mjs': "export default 'esm';",
      'lib/data.json': '{"v":"data"}',
      'node_modules/pkg/index.js': "module.exports = 'app';",
      'other/node_modules/pkg/index.js': "module.exports = 'other';",
      'other/node_modules/extra/index.js': "module.exports = 'extra';",
      'other/x.js': '',
      'other/node_modules/.dot/client.js': "module.exports = 'dot';",
      'asked/dep.js': "module.exports = 'dep';",
      'asked/loads.js': "module.exports = require('./dep');",
      'asked/fails.js':
        "if (!require('./state').ready) throw new Error('not yet'); module.exports = 'loads';",
      'asked/state.js': '',
    },
    links: { 'node_modules/linked': '../other/node_modules/extra' },
  },
  code: `
const M = require('module');
const path = require('path');
const at = (...p) => path.join(__dirname, ...p);
const show = (v) => typeof v === 'string' && path.isAbsolute(v) ? path.relative(__dirname, v) : v;
const run = (fn) => { try { return show(fn()); } catch (e) { return [e.name, e.code, String(e.message).split('\\n')[0].split(__dirname).join('.')]; } };
const row = (label, ...values) => console.log(label, JSON.stringify(values));
const forget = (...files) => { for (const f of files) delete require.cache[at(f)]; };
/** Replaces a member for the time of fn. */
const under = (on, key, make, fn) => { const original = on[key]; on[key] = make(original); try { return fn(); } finally { on[key] = original; } };

const alias = (original) => function (request, ...rest) { return original.call(this, request === 'alias' ? at('lib/dep') : request, ...rest); };
row('alias', ...under(M, '_resolveFilename', alias, () => [run(() => require('alias')), run(() => require.resolve('alias'))]), run(() => require.resolve('alias')));
row('alias put back: what was required stays known', run(() => require('alias')));
forget('lib/dep.js');
row('until it leaves the cache', run(() => require('alias')), run(() => require('./lib/dep')));

row('virtual', ...under(M, '_load', (load) => function (request) { return request === 'virtual' ? 'virtual' : load.apply(this, arguments); }, () => [run(() => require('virtual')), run(() => require('./lib/uses'))]), run(() => require('virtual')));
const seen = [];
under(M.prototype, 'require', (require) => function (id) { seen.push(id); return require.apply(this, arguments); }, () => { forget('lib/uses.js'); require('./lib/uses'); require('path'); });
row('prototype.require', seen);
module.require = (id) => 'own ' + id;
row('module.require', run(() => require('./lib/dep')));
delete module.require;
row('module.require put back', run(() => require('./lib/dep')));

row('prototype.load', ...under(M.prototype, 'load', () => function (file) { this.exports = ['replaced', path.basename(file), this.filename, this.paths, this.loaded]; }, () => [run(() => require('./lib/late')), run(() => require('./lib/x.mjs'))]));
forget('lib/late.js', 'lib/x.mjs');
row('prototype.load put back', run(() => require('./lib/late')), run(() => require('./lib/x.mjs').default));
forget('lib/x.mjs');

row('_nodeModulePaths', ...under(M, '_nodeModulePaths', (paths) => (from) => [at('other/node_modules'), ...paths(from)], () => {
  forget('lib/uses.js');
  require('./lib/uses');
  return [run(() => M.createRequire(at('lib/y.js'))('extra')), run(() => require.resolve('extra', { paths: [at('lib')] })), require.cache[at('lib/uses.js')].paths.slice(0, 2).map(show)];
}));
row('_findPath', ...under(M, '_findPath', (find) => (request, ...rest) => request === 'found' ? at('lib/dep.js') : find(request, ...rest), () => [run(() => require('found')), run(() => require.resolve('found'))]));
row('_resolveLookupPaths', ...under(M, '_resolveLookupPaths', (paths) => (request, parent) => request === 'extra' ? [at('other/node_modules')] : paths(request, parent), () => [run(() => require('extra')), run(() => require.resolve('extra')), run(() => require.resolve.paths('extra').map(show))]));

const own = module.paths;
module.paths = [at('other/node_modules'), ...own];
row('module.paths', run(() => require('pkg')), run(() => require.resolve('extra')));
module.paths = own;
own.unshift(at('other/node_modules'));
row('module.paths in place', run(() => require('pkg')), run(() => require('.dot/client')));
own.shift();
own.push(at('other/node_modules'));
row('module.paths behind', run(() => require.resolve('pkg')), run(() => require.resolve('extra')));
own.pop();

// mockery: a cache of its own, then the old one back.
const first = require('./lib/patches.js');
row('patched by the module that loads', first.slice(0, 2), run(() => require('./lib/dep2')));
first[2]();
row('and back', run(() => require('./lib/dep2')));
const kept = require('./lib/data.json');
under(M, '_cache', () => ({}), () => {
  const again = require('./lib/data.json');
  row('_cache', again === kept, again, again === require('./lib/data.json'), Object.keys(M._cache).map(show), Object.keys(require.cache).includes(at('lib/data.json')));
});
row('_cache back', require('./lib/data.json') === kept);
under(M, '_extensions', (table) => ({ ...table, '.js': (m, file) => { m.exports = 'table ' + path.basename(file); } }), () => { forget('lib/late.js'); row('_extensions', run(() => require('./lib/late'))); });
forget('lib/late.js');
row('_extensions back', run(() => require('./lib/late')));

// Node remembers what \`require\` loaded for a directory's request, not what \`require.resolve\` answered.
require.resolve('./asked/dep');
require('./asked/loads');
require(at('asked/dep.js'));
require('linked');
row('a load that throws', run(() => require('./asked/fails'))[2]);
require('./asked/state').ready = true;
row('is not remembered', ...under(M, '_resolveFilename', (resolve) => function (request) { return request === './asked/fails' ? at('lib/dep2.js') : resolve.apply(this, arguments); }, () => [run(() => require('./asked/fails.js')), run(() => require('./asked/fails'))]));
row('remembered', ...under(M, '_resolveFilename', () => () => at('lib/dep2.js'), () => [run(() => require('./asked/dep')), run(() => require('./asked/loads')), run(() => require('linked')), run(() => M.createRequire(at('asked/x.js'))(at('asked/dep.js')))]));

forget('asked/state.js');
require('./asked/state');
forget('asked/state.js');
row('one gone from the cache is forgotten', ...under(M, '_resolveFilename', (resolve) => function (request) { return request === './asked/state' ? at('lib/dep2.js') : resolve.apply(this, arguments); }, () => [run(() => require('./asked/state')), typeof require('./asked/state.js'), run(() => require('./asked/state'))]));

// Two tools over one another, the first gone first.
const original = M._load;
const originalResolve = M._resolveFilename;
const calls = [];
const one = (M._load = function (request) { calls.push('one ' + request); return original.apply(this, arguments); });
const two = (M._load = function (request) { calls.push('two ' + request); return one.apply(this, arguments); });
M._resolveFilename = alias(originalResolve);
require('./lib/dep');
row('two', calls.splice(0), run(() => require('alias')));
M._load = original;
row('both dropped at once', run(() => require('./lib/dep')), calls.splice(1));
M._resolveFilename = originalResolve;
M._load = two;
require('./lib/dep');
row('left behind', calls.splice(0));
M._load = original;

// What a replaced member throws leaves no half-loaded module.
const refuse = (load) => function (request) { if (request === 'refused') throw new RangeError('refused'); return load.apply(this, arguments); };
row('throws', under(M, '_load', refuse, () => run(() => require('./lib/half'))), at('lib/half.js') in require.cache, module.children.some((c) => c.filename === at('lib/half.js')));
under(M.prototype, 'load', () => () => { throw new RangeError('no load'); }, () => row('load throws', run(() => require('./lib/half')), at('lib/half.js') in require.cache));
row('then', run(() => under(M, '_load', (load) => function (request) { return request === 'refused' ? 0 : load.apply(this, arguments); }, () => require('./lib/half'))));

// Answers of a patched _resolveFilename that name no file.
const answer = (value) => under(M, '_resolveFilename', (resolve) => function (request) { return request === 'odd' ? value : resolve.apply(this, arguments); }, () => run(() => require('odd')));
row('odd answers', answer(at('none.js')), answer('fs') === require('fs'), answer(null), answer({ toString: () => at('lib/dep.js') }));
const named = under(M._extensions, '.js', () => (m, file) => { m.exports = path.basename(file); }, () => answer(at('lib/late.js') + '?namespace=1'));
row('a name with a query goes to the hook', named);

row('members', M.globalPaths.every((p) => typeof p === 'string'), typeof M._pathCache, Object.getPrototypeOf(M._pathCache), module.isPreloading, run(() => M._findPath('none', [at('lib')])), run(() => M._findPath('./dep', [at('lib')])), run(() => M._findPath('dep', null)), run(() => M._findPath(at('lib/dep'), [])), run(() => M._resolveLookupPaths('./dep', module)[0] === __dirname), M._resolveLookupPaths('fs', module), M._resolveLookupPaths('./dep', null));
const loadedTwice = new M(at('lib/dep.js'), null);
loadedTwice.load(at('lib/dep.js'));
row('load by hand', loadedTwice.exports, loadedTwice.loaded, show(loadedTwice.filename), loadedTwice.paths.length > 0, run(() => loadedTwice.load(at('lib/dep.js')))[1]);
const byHand = new M(at('lib/none.js'), null);
row('a module without paths', run(() => byHand._compile("return require('pkg')", at('lib/none.js')))[1]);
byHand.filename = at('lib/none.js');
row('require follows the module, not the compiled name', run(() => byHand._compile("return require('./dep')", at('other/x.js'))));
`,
} satisfies ParityCase;
