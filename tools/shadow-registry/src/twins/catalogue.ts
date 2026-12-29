import type { TwinCatalogueEntry } from './schema.ts';

/**
 * Shipped load-time redirect catalogue (data only).
 * Ranges are measured bounds against live Node 24.16.0 native packages:
 * - esbuild: >=0.17.0 <0.29.0 (verified 0.17.0 / 0.17.11 / 0.18.20 / 0.19.10 / 0.21.5 / 0.25.12 / 0.28.1 / 0.28.2)
 * - rollup: ^4.2.0 || ^5.0.0 (4.0.0–4.1.1 lack xxhashBase64Url; 4.1.3–4.1.6 lack parseAsync; verified 4.2.0 / 4.42.0 / 4.64.5 / 4.70.2 / 5.2.1)
 * - lightningcss: ^1.23.0 (<=1.22.1 lack wasm-node.cjs; verified 1.23.0 / 1.29.3 / 1.32.0 / 1.33.0)
 * - typescript: ^7.1.2 (Microsoft publishes the wasip1 build with each release since 7.1.1-rc,
 *   from the same commit; 7.0 has none; verified 7.1.2). `lib/tsc.js` is the launcher that execs
 *   the platform binary; the entry it becomes runs `lib/tsc.wasm` (runtime-js `typescript-twin.ts`)
 * - pnpm: >=12.9.1 <13 (native from 12 on; pnpm publishes the wasm build with each release since
 *   12.9.1, for WebContainers; verified 12.18.0 / 12.29.0 / 12.30.1 / 12.31.0). The twin is of the
 *   version the project pins (`pnpm.ts`)
 */
export const TWIN_CATALOGUE: readonly TwinCatalogueEntry[] = Object.freeze([
  Object.freeze({
    packageName: 'esbuild',
    admittedRange: '>=0.17.0 <0.29.0',
    redirects: Object.freeze({
      'lib/main.js': 'lib/main.js',
      'bin/esbuild': 'bin/esbuild',
    }),
    twin: Object.freeze({
      packageName: 'esbuild-wasm',
      version: 'same-as-trigger' as const,
    }),
  }),
  Object.freeze({
    packageName: 'rollup',
    admittedRange: '^4.2.0 || ^5.0.0',
    redirects: Object.freeze({
      'dist/native.js': 'dist/native.js',
    }),
    twin: Object.freeze({
      packageName: '@rollup/wasm-node',
      version: 'same-as-trigger' as const,
    }),
  }),
  Object.freeze({
    packageName: 'lightningcss',
    admittedRange: '^1.23.0',
    redirects: Object.freeze({
      'node/index.js': 'wasm-node.cjs',
      'node/index.mjs': 'wasm-node.mjs',
    }),
    twin: Object.freeze({
      packageName: 'lightningcss-wasm',
      version: 'same-as-trigger' as const,
    }),
  }),
  Object.freeze({
    packageName: 'typescript',
    admittedRange: '^7.1.2',
    redirects: Object.freeze({
      'lib/tsc.js': 'dist/index.js',
    }),
    twin: Object.freeze({
      packageName: '@typescript/typescript-wasip1-wasm',
      version: 'same-as-trigger' as const,
    }),
  }),
  Object.freeze({
    packageName: 'pnpm',
    admittedRange: '>=12.9.1 <13',
    redirects: Object.freeze({
      'bin/pnpm.mjs': 'dist/pnpm.mjs',
    }),
    twin: Object.freeze({
      packageName: '@pnpm/wasm',
      version: 'pinned-by-project' as const,
    }),
  }),
]);
