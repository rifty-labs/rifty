export const ROLLUP_NATIVE_SHIM = `// rifty: rollup native bindings shim — real WASM parser (shadow registry, install-time)
// 4.0.0-4.1.1: rollup's ESM entry imports this name, the wasm build lacks it.
exports.xxhashBase64Url = undefined;
module.exports = require('@rollup/wasm-node/dist/native.js');
`;
