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
