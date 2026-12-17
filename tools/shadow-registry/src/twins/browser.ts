import { TWIN_CATALOGUE } from './catalogue.ts';
import type { TwinCatalogueEntry } from './schema.ts';

export const ROLLUP_NATIVE_SHIM = `// rifty: rollup native bindings shim — real WASM parser (shadow registry, install-time)
const native = require('@rollup/wasm-node/dist/native.js');

exports.parse = native.parse;
exports.parseAsync = native.parseAsync;
exports.xxhashBase64Url = native.xxhashBase64Url;
exports.xxhashBase36 = native.xxhashBase36;
exports.xxhashBase16 = native.xxhashBase16;
`;

// The installed companion already supplies the exact binding. Preserve offline installs.
export const BROWSER_TWINS = Object.freeze(
  TWIN_CATALOGUE.flatMap<
    TwinCatalogueEntry & {
      readonly requiredFiles: readonly string[];
      readonly installedSource?: string;
    }
  >((rule) => {
    if (rule.packageName === 'rollup')
      return [
        Object.freeze({
          ...rule,
          installedSource: ROLLUP_NATIVE_SHIM,
          requiredFiles: [
            'dist/wasm-node/bindings_wasm.js',
            'dist/wasm-node/bindings_wasm_bg.wasm',
          ],
        }),
      ];
    if (rule.packageName === 'lightningcss')
      return [
        Object.freeze({
          ...rule,
          requiredFiles: ['lightningcss_node.wasm', 'node_modules/napi-wasm/index.js'],
        }),
      ];
    return [];
  }),
);
