import { TWIN_CATALOGUE } from './catalogue.ts';
import type { TwinCatalogueEntry } from './schema.ts';

import { ROLLUP_NATIVE_SHIM } from '../rollup-shim.ts';

// The installed companion already supplies the exact binding. Preserve offline installs.
export const BROWSER_TWINS = Object.freeze(
  TWIN_CATALOGUE.flatMap<
    TwinCatalogueEntry & {
      readonly requiredFiles: readonly string[];
      /** Unpacked size this package may reach; default 32 MiB. */
      readonly maxBytes?: number;
      readonly installedSource?: string;
    }
  >((rule) => {
    if (rule.packageName === 'esbuild')
      return [Object.freeze({ ...rule, requiredFiles: ['esbuild.wasm'] })];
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
    if (rule.packageName === 'typescript')
      return [
        Object.freeze({
          ...rule,
          requiredFiles: ['lib/tsc.wasm'],
          maxBytes: 128 * 1024 * 1024, // 7.1.2: 57.6 MB unpacked, 14.1 MB tarball
        }),
      ];
    if (rule.packageName === 'pnpm')
      return [
        Object.freeze({
          ...rule,
          requiredFiles: ['dist/pnpm.wasm', 'dist/run.mjs', 'dist/worker.mjs'],
          maxBytes: 128 * 1024 * 1024, // 12.31.0: 66 MB unpacked, 21 MB tarball
        }),
      ];
    return [];
  }),
);
