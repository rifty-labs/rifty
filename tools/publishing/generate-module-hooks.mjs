// Node's own loading path as the file a program's first `module.registerHooks()`, replaced member of
// `Module` or call of one reads (ADR-0640, ADR-0708) →
// runtime-js `module-loader/generated/module-hooks.js`: `module-loader/hooked-loading.ts`,
// `cjs-resolution.ts`, `wrapped-body.ts` and `module-hooks.ts`. What it shares with the bundle comes as `host`.
//   --write | --check
import { generateHostScript } from './generate-host-script.mjs';

/** Names `hooked-loading-file.ts` hands over, by the module they are imported from. */
const HOST = {
  '@riftydev/io': ['Buffer', 'NotImplementedError'],
  '@riftydev/vfs/internal': ['isAbsolute', 'joinPath'],
  '../builtins/module.ts': ['WRAPPER', 'isLoaderBuiltin'],
  '../builtins/path.ts': ['dirname', 'resolve'],
  '../builtins/process.ts': ['getProcessCwd'],
  '../internal/host-function.ts': ['HostFunction'],
  '../internal/node-received.ts': ['invalidArgValue'],
  '../internal/node-startup-options.ts': ['nodeStartupOptions'],
  '../internal/node-validators.ts': ['ERR_INVALID_ARG_TYPE', 'nodeError', 'validators'],
  '../internal/posix-file-url.ts': ['URLConstructor', 'fileURLFromResolvedPath', 'isNodeUrl'],
  './cjs-cache.ts': ['CJS_CACHE_MISS', 'visibleModule'],
  './cjs.ts': ['compileCjsSource', 'registeredExtension'],
  './data-url.ts': ['readDataUrl'],
  './errors.ts': ['ModuleLoadError'],
  './import-format-gap.ts': ['refuseImportFormat'],
  './import-url.ts': ['fileUrlToVfsPath'],
  './json-module.ts': ['parseJsonModule'],
  './module-url-errors.ts': [
    'ERR_INVALID_URL',
    'ERR_UNKNOWN_MODULE_FORMAT',
    'ERR_UNSUPPORTED_ESM_URL_SCHEME',
    'ERR_UNSUPPORTED_RESOLVE_REQUEST',
  ],
  './module-url.ts': ['filenameToUrl', 'mainImporter'],
  './resolved-module-read.ts': ['isTextFile', 'isTypeScriptFile', 'nodeExtname', 'packageTypeOf'],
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
