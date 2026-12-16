export const LIGHTNINGCSS_ALIAS_ESM = `export {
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

export const LIGHTNINGCSS_ALIAS_CJS = `module.exports = require('lightningcss-wasm');
`;

// Asyncify stores the suspended stack and pending value in module globals (#824).
// Keep the Node entry for serial work. Overlaps get private upstream JS + WASM,
// then release the instance from napi-wasm’s module-level environments array.
const isolatedBundle = `
const fs = require('node:fs');
const req = require('node:module').createRequire(entry);
const dir = require('node:path').dirname(entry);
let active = false, compiled, initBinding;
async function bundleAsync(options) {
  if (!active) {
    active = true;
    try { return await css.bundleAsync(options); }
    finally { active = false; }
  }
  compiled ??= new WebAssembly.Module(fs.readFileSync(dir + '/lightningcss_node.wasm'));
  initBinding ??= new Function('module', 'require', '__filename', fs.readFileSync(dir + '/index.cjs', 'utf8'));
  const napi = req('napi-wasm'), binding = {};
  let env;
  class Environment extends napi.Environment {
    constructor(instance) { super(instance); env = this; }
  }
  initBinding(binding, id => id === 'napi-wasm' ? { ...napi, Environment } : req(id), dir + '/index.cjs');
  try {
    await binding.exports.default(Promise.resolve(compiled));
    if (!options.resolver?.read) {
      options = { ...options, resolver: { ...options.resolver, read: path => fs.readFileSync(path, 'utf8') } };
    }
    return await binding.exports.bundleAsync(options);
  } finally {
    env?.destroy();
  }
}
module.exports = { ...css, bundleAsync };
`;

interface Scope {
  readonly dir: string;
  readonly pkg: { readonly name?: string; readonly version?: string };
}

// Select only our installed facade or an authenticated load-time redirect.
// The resolved path, package bytes and shadow receipts stay unchanged.
export function twinEntrySource(
  scope: Scope,
  path: string,
  source: string,
  hook?: { owns(scope: Scope): boolean },
): string {
  const installed = scope.pkg.name === 'lightningcss';
  if (!installed && !(scope.pkg.name === 'lightningcss-wasm' && hook?.owns(scope))) return source;
  const base = installed ? 'index' : 'wasm-node';
  if (path === `${scope.dir}/${base}.mjs` && (!installed || source === LIGHTNINGCSS_ALIAS_ESM)) {
    return `import css from './${base}.cjs';
export const { Features, browserslistToTargets, bundle, bundleAsync, composeVisitors, transform, transformStyleAttribute } = css;
export default ${installed ? 'css' : 'css.default'};`;
  }
  if (path !== `${scope.dir}/${base}.cjs` || (installed && source !== LIGHTNINGCSS_ALIAS_CJS))
    return source;
  const primary = installed
    ? "const entry = require.resolve('lightningcss-wasm'), css = require('lightningcss-wasm');"
    : "const entry = __filename; module._compile(require('node:fs').readFileSync(entry, 'utf8'), entry); const css = module.exports;";
  return primary + isolatedBundle;
}
