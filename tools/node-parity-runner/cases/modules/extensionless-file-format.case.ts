import type { ParityCase } from '../../src/types.ts';

/**
 * The format of a file without an extension, or with one Node does not know (`.foo`), as `import`
 * and `require` reach it, in each package scope. Node 24 (`esm/get_format.js`, `cjs/loader.js`):
 * `import` of an extensionless file is ESM under `"type": "module"`, CommonJS under
 * `"type": "commonjs"`, detected otherwise, WebAssembly by its magic bytes outside a CommonJS
 * scope; `import` of `.foo` is ERR_UNKNOWN_FILE_EXTENSION. `require` of either is detected in every
 * scope (CommonJS first). The entry route: `esm-files-rows.ts` (isolate host).
 */
const SOURCES = {
  esm: 'export const k = "esm";\n',
  cjs: 'module.exports = { k: "cjs" };\n',
  ambiguous: 'globalThis.seen = (globalThis.seen || 0) + 1;\n',
  shebang: '#!/usr/bin/env node\nexport const k = "shebang-esm";\n',
  wasm: '\u0000asm\u0001\u0000\u0000\u0000',
};

const files: Record<string, string> = {};
for (const [scope, pkg] of [
  ['module', '{"type":"module"}'],
  ['commonjs', '{"type":"commonjs"}'],
  ['typeless', '{}'],
] as const) {
  files[`${scope}/package.json`] = pkg;
  for (const [name, text] of Object.entries(SOURCES)) {
    // Distinct files per route: `import` and `require` of one file are separate module instances
    // when the routes disagree (Node); this case pins each route's format, not that identity.
    files[`${scope}/imp-${name}`] = text;
    files[`${scope}/req-${name}`] = text;
  }
  files[`${scope}/imp-esm.foo`] = SOURCES.esm;
  files[`${scope}/imp-cjs.foo`] = SOURCES.cjs;
  files[`${scope}/req-esm.foo`] = SOURCES.esm;
  files[`${scope}/req-cjs.foo`] = SOURCES.cjs;
}

const c: ParityCase = {
  kind: 'esm',
  setup: { files },
  code: `
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    const show = (value) =>
      value && typeof value === 'object'
        ? Object.prototype.toString.call(value) + ' ' + JSON.stringify(Object.keys(value)) +
          ('k' in value ? ' k=' + value.k : '')
        : String(value);
    const failure = (error) => (error && (error.code || error.name)) + '';
    for (const scope of ['module', 'commonjs', 'typeless']) {
      for (const name of ['esm', 'cjs', 'ambiguous', 'shebang', 'wasm', 'esm.foo', 'cjs.foo']) {
        let line = scope + ' ' + name + ' import: ';
        try { line += show(await import('./' + scope + '/imp-' + name)); }
        catch (error) { line += failure(error); }
        line += ' | require: ';
        globalThis.seen = 0;
        try { line += show(require('./' + scope + '/req-' + name)); }
        catch (error) { line += failure(error); }
        console.log(line);
      }
    }
  `,
  expected: [
    'module esm import: [object Module] ["k"] k=esm | require: [object Module] ["k"] k=esm',
    'module cjs import: ReferenceError | require: [object Object] ["k"] k=cjs',
    'module ambiguous import: [object Module] [] | require: [object Object] []',
    'module shebang import: [object Module] ["k"] k=shebang-esm | require: [object Module] ["k"] k=shebang-esm',
    'module wasm import: NotImplementedError | require: SYNTAX_ERROR',
    'module esm.foo import: ERR_UNKNOWN_FILE_EXTENSION | require: [object Module] ["k"] k=esm',
    'module cjs.foo import: ERR_UNKNOWN_FILE_EXTENSION | require: [object Object] ["k"] k=cjs',
    // Node: import reads "commonjs", the CommonJS loader detects ESM and require()s it mid-load.
    'commonjs esm import: ERR_REQUIRE_CYCLE_MODULE | require: [object Module] ["k"] k=esm',
    'commonjs cjs import: [object Module] ["default","module.exports"] | require: [object Object] ["k"] k=cjs',
    'commonjs ambiguous import: [object Module] ["default","module.exports"] | require: [object Object] []',
    'commonjs shebang import: ERR_REQUIRE_CYCLE_MODULE | require: [object Module] ["k"] k=shebang-esm',
    'commonjs wasm import: SYNTAX_ERROR | require: SYNTAX_ERROR',
    'commonjs esm.foo import: ERR_UNKNOWN_FILE_EXTENSION | require: [object Module] ["k"] k=esm',
    'commonjs cjs.foo import: ERR_UNKNOWN_FILE_EXTENSION | require: [object Object] ["k"] k=cjs',
    'typeless esm import: [object Module] ["k"] k=esm | require: [object Module] ["k"] k=esm',
    'typeless cjs import: [object Module] ["default","module.exports"] | require: [object Object] ["k"] k=cjs',
    'typeless ambiguous import: [object Module] ["default","module.exports"] | require: [object Object] []',
    'typeless shebang import: [object Module] ["k"] k=shebang-esm | require: [object Module] ["k"] k=shebang-esm',
    'typeless wasm import: NotImplementedError | require: SYNTAX_ERROR',
    'typeless esm.foo import: ERR_UNKNOWN_FILE_EXTENSION | require: [object Module] ["k"] k=esm',
    'typeless cjs.foo import: ERR_UNKNOWN_FILE_EXTENSION | require: [object Object] ["k"] k=cjs',
    '',
  ].join('\n'),
  // Declared (Node's side): no WebAssembly ESM integration, the import is that named gap (compat
  // modules.md "WebAssembly module imports"); a CommonJS compile error is the loader's
  // `ModuleLoadError` SYNTAX_ERROR (backlog runtime-js/module-compile-error-node-syntax-error).
  nodeDeclared: (stdout) =>
    stdout
      .replace(/wasm import: \[object Module\] \[\]/g, 'wasm import: NotImplementedError')
      .replace(/\bSyntaxError\b/g, 'SYNTAX_ERROR'),
};

export default c;
