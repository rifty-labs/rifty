// Loading under `module.registerHooks()` as the file a program's first registration reads (ADR-0640) →
// runtime-js `module-loader/generated/module-hooks.js`: `module-loader/hooked-loading.ts` and
// `module-hooks.ts`. What it shares with the bundle comes as `host`.
//   --write | --check
import { generateHostScript } from './generate-host-script.mjs';

/** Names `hooked-loading-file.ts` hands over, by the module they are imported from. */
const HOST = {
  '@riftydev/io': ['Buffer', 'NotImplementedError'],
  '@riftydev/vfs/internal': ['isAbsolute', 'joinPath'],
  '../builtins/module.ts': ['isLoaderBuiltin'],
  '../builtins/process.ts': ['getProcessCwd'],
  '../internal/node-received.ts': ['invalidArgValue'],
  '../internal/node-startup-options.ts': ['nodeStartupOptions'],
  '../internal/node-validators.ts': ['ERR_INVALID_ARG_TYPE', 'nodeError'],
  '../internal/posix-file-url.ts': ['URLConstructor', 'fileURLFromResolvedPath'],
  './cjs-cache.ts': ['CJS_CACHE_MISS'],
  './cjs.ts': ['compileCjsSource', 'registeredExtension'],
  './errors.ts': ['ModuleLoadError'],
  './import-format-gap.ts': ['refuseImportFormat'],
  './import-url.ts': ['fileUrlToVfsPath'],
  './module-url.ts': ['filenameToUrl', 'mainImporter'],
  './not-found-errors.ts': ['ERR_UNSUPPORTED_ESM_URL_SCHEME'],
  './resolved-module-read.ts': ['isTypeScriptFile', 'nodeExtname'],
  './resolver-profile.ts': ['withConditions'],
};

await generateHostScript({
  name: 'module-hooks.js',
  entry: 'module-loader/hooked-loading.ts',
  exported: 'createHookedLoading',
  host: HOST,
  globals: ['Error', 'Map', 'RangeError', 'Set', 'TypeError', 'WeakMap'],
  assetUrl: 'moduleHooksAssetUrl',
  sourceURL: 'node:internal/modules/customization_hooks',
  generator: 'generate-module-hooks.mjs',
  command: 'module-hooks:generate',
  notice:
    '// Port of Node.js v24.16.0, Copyright Node.js contributors, MIT (THIRD_PARTY_NOTICES.md).\n',
});
