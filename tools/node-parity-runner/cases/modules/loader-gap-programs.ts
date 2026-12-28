/**
 * `node main.mjs` programs over the module loader's named gaps, shared by the isolate
 * (`packages/isolate-host/tests/esm-files-rows.ts`) and the browser hosts
 * (`tests/browser-unit/fixtures/node-file-programs.ts`), pinned on each against live Node v24.16.0.
 * The message is cut before its ` (` detail.
 */

/** `import()` of a `.wasm` file: Node 24.16.0 gives a WebAssembly module namespace + ExperimentalWarning. */
export const WASM_IMPORT_FILES: Readonly<Record<string, string>> = {
  'main.mjs': `try { const m = await import('./a.wasm'); console.log(Object.keys(m).join()) } catch (e) { console.log(e.name, e.message.split(' (')[0]) }`,
  'a.wasm': '\0asm\x01\0\0\0',
};

/** `module.register` of an empty hooks file: Node runs it (returns `undefined`). */
export const MODULE_REGISTER_FILES: Readonly<Record<string, string>> = {
  'main.mjs': `import { register } from 'node:module'; try { register('./h.mjs', import.meta.url); console.log('registered') } catch (e) { console.log(e.name, e.message.split(' (')[0]) }`,
  'h.mjs': '',
};

/** A query in a `file:` URL import: one instance per URL. */
export const URL_INSTANCE_FILES: Readonly<Record<string, string>> = {
  'main.mjs': `try { const a = await import(new URL('./m.mjs?a', import.meta.url)); const b = await import(new URL('./m.mjs?b', import.meta.url)); console.log(a === b, globalThis.n) } catch (e) { console.log(e.name, e.feature) }`,
  'm.mjs': 'globalThis.n = (globalThis.n || 0) + 1;',
};

/** What instrumentation (require-in-the-middle), mocks (proxyquire) and aliases (module-alias) replace. */
export const MODULE_INTERCEPTION_FILES = {
  'app.js': `
const Module = require('node:module');
const trace = require('./trace.cjs');
const http = require('http');
const pkg = require('pkg');
console.log(http.traced, pkg.traced, pkg.inner(), require('http') === http);
const { _load } = Module;
Module._load = function (request, parent, isMain) {
  return request === './db' ? { name: 'mock' } : _load.call(this, request, parent, isMain);
};
console.log(require('./user').db);
// The one beneath leaves first and takes the mock with it; the mock's own leaving brings it back.
trace.off();
delete require.cache[require.resolve('./user')];
console.log(require('./user').db, require('./db').name);
Module._load = _load;
console.log(require('./late').traced);
trace.off();
const { _resolveFilename } = Module;
Module._resolveFilename = function (request, ...rest) {
  return _resolveFilename.call(this, request.replace(/^@app/, __dirname), ...rest);
};
console.log(require('@app/db').name, require.resolve('@app/db') === require.resolve('./db'));
Module._resolveFilename = _resolveFilename;
try { require('@app/user'); } catch (error) { console.log(error.code); }
import('./imports.mjs');
`,
  'trace.cjs': `
const Module = require('module');
const original = Module._load;
const seen = new Set();
Module._load = function (request) {
  const exports = original.apply(this, arguments);
  if (/^(node:)?http$|pkg|late|cjs-dep/.test(request) && !seen.has(exports)) {
    seen.add(exports);
    exports.traced = 'traced ' + request.split('/').pop();
  }
  return exports;
};
exports.off = () => { Module._load = original; };
`,
  'db.js': "exports.name = 'db';\n",
  'user.js': "exports.db = require('./db').name;\n",
  'late.js': '',
  'node_modules/pkg/index.js':
    "exports.inner = () => require('./lib/inner').traced ?? 'inner alone';\n",
  'node_modules/pkg/lib/inner.js': "exports.name = 'inner';\n",
  'imports.mjs': `
import Module from 'node:module';
const { _load } = Module;
const loads = [];
Module._load = function (request) { loads.push(request.split('/').pop()); return _load.apply(this, arguments); };
console.log((await import('./cjs-dep.cjs')).default.name, loads);
Module._load = _load;
`,
  'cjs-dep.cjs': "exports.name = require('./db').name;\n",
} as const;

/** A thread and a child start with Node's own members, whatever the program that starts them replaced. */
export const MODULE_INTERCEPTION_CLEAN_FILES = {
  'main.js': `
const Module = require('module');
const { _load } = Module;
Module._load = function (request) { return request === 'virtual' ? 'virtual' : _load.apply(this, arguments); };
console.log('main', require('virtual'));
const { Worker } = require('worker_threads');
new Worker('./probe.js').on('exit', () => {
  require('child_process').fork('./probe.js', ['child']).on('exit', (code) => console.log('main', require('virtual'), code));
});
`,
  'probe.js': `
let found;
try { found = require('virtual'); } catch (error) { found = error.code; }
console.log(process.argv[2] ?? 'thread', found);
`,
} as const;

/** `registerHooks()`: modules that are no file, a file's text rewritten, `deregister()`; both `import` and `require`. */
export const REGISTER_HOOKS_FILES = {
  'main.mjs': `import { createRequire, registerHooks } from 'node:module';
const text = { 'virtual:cfg': 'export default import.meta.url;', 'virtual:cjs': 'exports.id = module.id;' };
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (text[specifier]) return { url: specifier, shortCircuit: true };
    const found = next(specifier, context);
    console.log('resolve', specifier, context.parentURL.split('/').pop(), found.format);
    return found;
  },
  load(url, context, next) {
    if (text[url]) return { format: url.endsWith('cjs') ? 'commonjs' : 'module', source: text[url], shortCircuit: true };
    const loaded = next(url, context);
    console.log('load', url.split('/').pop(), context.format, loaded.format);
    return { ...loaded, source: loaded.source && String(loaded.source).replace('NAME', 'hooked') };
  },
});
const require = createRequire(import.meta.url);
console.log((await import('virtual:cfg')).default, require('virtual:cjs').id);
console.log((await import('./dep.mjs')).name, require('./dep.cjs').name);
hooks.deregister();
console.log((await import('./late.mjs')).name, (await import('virtual:cfg')).default);
`,
  'dep.mjs': "import { sep } from 'node:path';\nexport const name = 'NAME ' + sep;\n",
  'dep.cjs': "exports.name = require('./late.cjs').name;\n",
  'late.cjs': "exports.name = 'NAME';\n",
  'late.mjs': "export const name = 'NAME';\n",
};

/**
 * Tools' ways into a file's own variables. `open.js`, as rewire: text added to both halves of `Module.wrapper`,
 * taken back at its first `require`. `infect.js`, as requizzle (jsdoc): `Module.wrap` replaced, for what the
 * file requires too, and left replaced by one that adds nothing.
 */
export const MODULE_WRAPPER_FILES = {
  'open.js': `const Module = require('module'), path = require('path');
const [head, tail] = Module.wrapper;
const reset = () => { Module.wrapper[0] = head; Module.wrapper[1] = tail; };
module.exports = (file) => {
  const target = new Module(path.join(__dirname, file), module.parent);
  const own = target.require;
  target.require = (id) => { reset(); target.require = own; return target.require(id); };
  const js = Module._extensions['.js'];
  Module._extensions['.js'] = (m, f) => {
    const { _compile } = m;
    m._compile = function (text, name) { m._compile = _compile; return m._compile(text.replace(/\\bconst /g, 'let   '), name); };
    js(m, f);
  };
  Module.wrapper[0] = head + 'const fs = globalThis.fakeFs; { ';
  Module.wrapper[1] = '\\n;module.exports.get = (n) => eval(n); module.exports.set = (n, v) => { const old = eval(n); eval(n + " = v"); return () => eval(n + " = old"); }; }' + tail;
  try { target.load(target.id); } finally { Module._extensions['.js'] = js; reset(); }
  return target.exports;
};
`,
  'infect.js': `const Module = require('module'), path = require('path');
const [head, tail] = Module.wrapper;
const loaded = {};
module.exports = function infect(file, before, after, parent) {
  const name = Module._resolveFilename(file, parent);
  if (loaded[name]) return loaded[name].exports;
  const target = (loaded[name] = new Module(name, parent));
  target.require = (id) => infect(id, before, after, target);
  Module.wrap = (script) => head + before + script + after + tail;
  target.load(name);
  Module.wrap = (script) => head + script + tail;
  return target.exports;
};
`,
  'lib.js': `const path = require('./dep.js');
const limit = 3;
let count = 0;
module.exports = { box: () => { count++; return limit; }, file: () => path.name, fake: typeof fs, line: () => new Error('x').stack.split('\\n')[1].split(':').at(-2) };
`,
  'dep.js': `exports.name = 'dep'; exports.fake = typeof fakeFs;`,
  'main.js': `globalThis.fakeFs = undefined;
const Module = require('module');
const open = require('./open.js');
const lib = open('lib.js');
console.log(lib.get('limit'), lib.box(), lib.fake, lib.line(), Object.keys(lib).join());
const undo = lib.set('limit', 10);
console.log(lib.box(), lib.get('count')); undo(); console.log(lib.box());
lib.set('path', { name: 'fake' });
console.log(lib.file(), require('./dep.js').name);
const again = open('lib.js');
console.log(again === lib, again.box(), again.get('count'), again.file(), require('./lib.js').get);
try { lib.get('nope'); } catch (e) { console.log(e.name, e.message); }
const infected = require('./infect.js')('./lib.js', 'var fakeFs = 1;', '\\n;module.exports.limit = typeof limit;', module);
console.log(infected.limit, infected.box(), infected.file(), Object.keys(infected).join());
delete require.cache[require.resolve('./dep.js')];
console.log(require('./dep.js'), Module.wrap('x') === Module.wrapper.join('x'));
`,
};
