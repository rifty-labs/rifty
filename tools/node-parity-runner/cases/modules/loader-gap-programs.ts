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

/** A query in a `file:` URL import: Node loads a second instance, rifty drops the query (one instance). */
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
