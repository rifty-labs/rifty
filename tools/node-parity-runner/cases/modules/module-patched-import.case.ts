import type { ParityCase } from '../../src/types.ts';

/** `import` of a CommonJS file calls the `Module._load` of the moment and reads the module, not its answer. */
export default {
  kind: 'esm',
  setup: {
    files: {
      'a.cjs': "exports.a = 'a'; exports.b = require('./b.cjs');",
      'b.cjs': "module.exports = 'b';",
      'c.cjs': "exports.c = 'c';",
      'd.cjs': "exports.d = 'd';",
      'e.cjs': "exports.e = 'e';",
      'null.cjs': 'module.exports = null;',
      'undefined.cjs': 'module.exports = undefined;',
      'leaves.cjs': 'delete require.cache[__filename]; exports.left = 1;',
      'static.mjs': "import c from './c.cjs'; import { d } from './d.cjs'; export { c, d };",
      'node_modules/pk/index.js': "module.exports = 'pk';",
      'loaded.cjs': "exports.l = 'loaded';",
      'hooked.cjs': "exports.b = require('./b.cjs');",
      'commented.cjs': "exports.text = 'AS READ';",
      'suffix.cjs': "exports.text = 'not by its handler';",
      'self.cjs': `
const M = require('module');
const { _resolveFilename } = M;
M._resolveFilename = function (request, ...rest) {
  return _resolveFilename.call(this, request === '@self/x' ? __dirname + '/c.cjs' : request, ...rest);
};
module.exports = require('@self/x');
M._resolveFilename = _resolveFilename;`,
      'self.mjs': "import self from './self.cjs'; export { self };",
      'late.cjs': "module.exports = 'late';",
      'aliased.cjs': "module.exports = require('@lib/names');",
      'moved.cjs': "module.exports = require('./lib/names.cjs');",
      'lib/names.cjs': "exports.named = 'names';",
      'lib/other.cjs': "exports.other = 'other';",
      'named.mjs': "import { named } from './aliased.cjs'; export { named };",
    },
  },
  code: `
import M, { createRequire } from 'node:module';
import path from 'node:path';
const require = createRequire(import.meta.url);
require('./loaded.cjs');
const load = M._load;
const resolve = M._resolveFilename;
let seen = [];
M._load = function (request, parent, isMain) {
  seen.push([path.basename(request), typeof parent, isMain]);
  if (request === './b.cjs') return 'mocked b';
  if (request.endsWith('e.cjs')) return 'not read';
  return load.apply(this, arguments);
};
M._resolveFilename = function (request) { seen.push(['resolve ' + path.basename(request)]); return resolve.apply(this, arguments); };
const show = (label, value) => { console.log(label, JSON.stringify([value, seen])); seen = []; };
show('import()', (await import('./a.cjs')).default);
show('again', (await import('./a.cjs')).default);
show('required', require('./a.cjs'));
show('static', { ...(await import('./static.mjs')) });
show('package', (await import('pk')).default);
show('no module of its own', (await import('./e.cjs')).default);
for (const file of ['null', 'undefined', 'leaves']) {
  const { default: value } = await import(\`./\${file}.cjs\`);
  show(file, [value, value === undefined]);
}
show('loaded by require before', (await import('./loaded.cjs')).default);
M._load = load;
M._resolveFilename = function (request, ...rest) {
  seen.push(path.basename(request));
  const file = { '@lib/names': 'names.cjs', './lib/names.cjs': 'other.cjs' }[request];
  return resolve.call(this, file ? path.join(import.meta.dirname, 'lib', file) : request, ...rest);
};
show('names of an aliased re-export', { ...(await import('./named.mjs')) });
console.log('names of a moved re-export', Object.keys(await import('./moved.cjs')).join());
seen = [];
show('builtin', typeof (await import('node:os')).default);
M._load = load;
M._resolveFilename = resolve;
show('put back', require('./b.cjs'));
show('a file that aliases for itself', [(await import('./self.mjs')).self, Object.keys(await import('./self.cjs'))]);
const hooks = M.registerHooks({
  resolve(specifier, context, next) { seen.push('resolve hook ' + path.basename(specifier)); return next(specifier, context); },
  load(url, context, next) {
    seen.push('load hook ' + path.basename(url));
    const loaded = next(url, context);
    return url.endsWith('commented.cjs') && context.conditions.includes('require') ? { ...loaded, source: 'exports.text = 1;' } : loaded;
  },
});
M._load = function (request, parent, isMain, options) {
  seen.push([path.basename(request), isMain, options]);
  return request === './b.cjs' ? 'mocked b' : load.apply(this, arguments);
};
show('under hooks', (await import('./hooked.cjs')).default);
const passing = M._load;
M._load = (request, parent, isMain) => load(request, parent, isMain);
show('its options lost', (await import('./commented.cjs')).default);
M._load = passing;
M._extensions['.cjs'] = (module) => { module.exports = 'by its handler'; };
show('a handler of the suffix', (await import('./suffix.cjs')).default);
delete M._extensions['.cjs'];
hooks.deregister();
show('hooks gone', (await import('./late.cjs')).default);
`,
} satisfies ParityCase;
