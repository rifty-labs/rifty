import type { TwinSubstitutionHook } from './twin-substitution.ts';

// Exact entry bytes from the two installer recipes (ADR-0543). The parity
// test mounts the generated catalog so drift cannot silently disable isolation.
const LIGHTNINGCSS_ALIAS_ESM = `export {
  Features,
  browserslistToTargets,
  bundle,
  bundleAsync,
  composeVisitors,
  transform,
  transformStyleAttribute,
} from 'lightningcss-wasm';

import * as lightningcss from 'lightningcss-wasm';
export default lightningcss;
`;

const LIGHTNINGCSS_ALIAS_CJS = `module.exports = require('lightningcss-wasm');
`;

// Asyncify and napi-wasm both root per-call state in module globals (#824).
// Run the Node entry synchronously so it consumes options and visitor factories
// before returning. Private module scopes let even abandoned calls be collected.
const isolatedBundle = `
const fs = require('node:fs');
const Buffer = globalThis.Buffer ?? require('node:buffer').Buffer;
const req = require('node:module').createRequire(entry);
const compile = (filename, params) =>
  require('node:vm').compileFunction(fs.readFileSync(filename, 'utf8'), params, { filename });
const initBinding = compile(entry, ['module', 'require', '__filename', 'WebAssembly']);
const initNapi = compile(req.resolve('napi-wasm'), ['exports']);

// Memoize only this entry's WASM read and compilation. CSS reads stay live.
const url = new URL('lightningcss_node.wasm', require('node:url').pathToFileURL(entry));
const bytes = fs.readFileSync(url);
const compiled = new WebAssembly.Module(bytes);
const files = {
  __proto__: fs,
  readFileSync(file, ...args) {
    return file?.href === url.href && !args.length ? bytes : fs.readFileSync(file, ...args);
  }
};
const wasm = {
  __proto__: WebAssembly,
  Module: function Module(input) {
    return input === bytes ? compiled : new WebAssembly.Module(input);
  }
};
function binding() {
  const napi = {}, mod = {};
  initNapi(napi);
  initBinding(mod, id => id === 'napi-wasm' ? napi : id === 'fs' ? files : req(id), entry, wasm);
  return mod.exports;
}
// napi-wasm returns views into the instance's linear memory.
const copy = bytes => Buffer.from(new Uint8Array(bytes).buffer);
// Upstream writes a default reader and the visitor factory result into options.
// Keep its instance closures out of caller-owned options and visitor callbacks.
function bundleAsync(options) {
  const deps = [];
  if (typeof options.visitor === 'function') {
    options.visitor = options.visitor({ addDependency(dep) { deps.push(dep); } });
  }
  return binding().bundleAsync({ ...options }).then(result => {
    if (deps.length) (result.dependencies ??= []).push(...deps);
    result.code = copy(result.code);
    if (result.map) result.map = copy(result.map);
    return result;
  });
}
module.exports = { ...binding(), bundleAsync };
`;

interface Scope {
  readonly dir: string;
  readonly pkg: {
    readonly name?: string;
    readonly version?: string;
    readonly main?: string;
    readonly module?: string;
    readonly type?: string;
  };
}

// Select only our installed facade or an authenticated load-time redirect.
// The resolved path, package bytes and shadow receipts stay unchanged.
export function twinEntrySource(
  scope: Scope,
  path: string,
  source: string,
  hook?: TwinSubstitutionHook,
): string {
  const { pkg, dir } = scope;
  const installed = pkg.name === 'lightningcss';
  if (!installed && pkg.name !== 'lightningcss-wasm') return source;
  const base = installed ? 'index' : 'wasm-node';
  const esm = path === `${dir}/${base}.mjs`;
  if (!esm && path !== `${dir}/${base}.cjs`) return source;
  if (installed) {
    if (
      pkg.type !== 'module' ||
      pkg.main !== './index.cjs' ||
      pkg.module !== './index.mjs' ||
      typeof pkg.version !== 'string' ||
      source !== (esm ? LIGHTNINGCSS_ALIAS_ESM : LIGHTNINGCSS_ALIAS_CJS)
    )
      return source;
  } else if (!hook?.owns?.(scope)) return source;
  if (esm) {
    return `import css from './${base}.cjs';
export const { Features, browserslistToTargets, bundle, bundleAsync, composeVisitors, transform, transformStyleAttribute } = css;
export default ${installed ? 'css' : 'css.default'};`;
  }
  if (!installed) return `const entry = __filename;${isolatedBundle}`;
  return `const entry = require.resolve('lightningcss-wasm');
const { dirname, join } = require('node:path');
const manifest = JSON.parse(require('node:fs').readFileSync(join(dirname(entry), 'package.json'), 'utf8'));
if (manifest.name !== 'lightningcss-wasm' || manifest.version !== ${JSON.stringify(pkg.version)}) {
  module.exports = require('lightningcss-wasm');
} else {
  ${isolatedBundle}
}`;
}
